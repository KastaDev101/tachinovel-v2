//
//  GalleryDownloaderTasks.swift — GalleryDownloader's URLSession delegate calls (on its queue): whole files and the
//  byte-range chunks of big videos (GalleryRangedFile.swift), HLS streams and their AVFoundation fallback, and the
//  transfers an earlier run of the app left in the background session.
//

import Foundation

extension GalleryDownloader {
    // MARK: Earlier runs

    func collectOrphans(_ tasks: [URLSessionTask]) {
        for case let task as URLSessionDownloadTask in tasks where byTask[task.taskIdentifier] == nil {
            let parts = (task.taskDescription ?? "").split(separator: "/", omittingEmptySubsequences: false)
            if parts.count == 4 {
                // A chunk of an earlier run: the chunks it saved are reused, this one is fetched again when asked.
                task.cancel()
                continue
            }
            guard let key = Self.key(task.taskDescription) else { continue }
            if task.state == .running || task.state == .suspended { orphans[key] = task }
        }
    }

    /// "id/name/retag" → "id/name".
    static func key(_ description: String?) -> String? {
        let parts = (description ?? "").split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 3, !parts[0].isEmpty, !parts[1].isEmpty else { return nil }
        return "\(parts[0])/\(parts[1])"
    }

    /// A transfer started by an earlier run, finished now: its file goes into its post's folder (when the folder is
    /// still there and no running job is fetching that same file).
    private func placeOrphan(_ task: URLSessionDownloadTask, at location: URL) {
        let parts = (task.taskDescription ?? "").split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 3, let id = GalleryDownloadStore.cleanId(parts[0]), GalleryDownloadStore.isPlainName(parts[1]),
              let dir = try? GalleryDownloadStore.folder(for: id), FileManager.default.fileExists(atPath: dir.path) else { return }
        if let job = jobs[id], job.active.values.contains(where: { $0.spec.name == parts[1] }) { return }
        let spec = GalleryDownloadSpec(url: task.originalRequest?.url ?? dir, headers: [:], name: parts[1], retag: parts[2] == "1", hls: false)
        _ = try? GalleryDownloadStore.place(location, response: task.response, into: dir, spec: spec)
    }

    private func activeFile(_ key: Int) -> (GalleryTaskRef, GalleryActiveFile)? {
        guard let ref = byTask[key], jobs[ref.job.id] === ref.job, let file = ref.job.active[ref.index] else { return nil }
        return (ref, file)
    }

    // MARK: HLS

    /// An HLS file: saved as one MP4; a stream the in-app route can't read gets AVFoundation's downloader; protected,
    /// live and too-large streams are skipped.
    func startHLS(_ job: GalleryDownloadJob, _ file: GalleryActiveFile) {
        guard let hlsSession else {
            return fail(job, GalleryDownloadFailure(message: "Downloads are unavailable", code: "UNAVAILABLE"), at: file.index)
        }
        // Grows with what the site has free (GalleryDownloader.growStreams); a page up to build 435 names no site: its
        // stream keeps the `parallel` it asked for.
        if job.site.key.hasPrefix("download:") { file.window = GalleryDownloadPlan.connections(file.spec.parallel) }
        var spec = file.spec
        spec.parallel = file.window
        let hls = GalleryHLSTask(spec: spec, dir: job.dir, session: hlsSession, queue: queue)
        file.hls = hls
        hls.start(progress: { [weak self] fraction, bytes in
            guard let self, self.jobs[job.id] === job, file.hls === hls else { return }
            file.bytes = bytes
            file.fraction = fraction * 0.98
            self.emit(job, force: false)
        }, completion: { [weak self] result in
            guard let self, self.jobs[job.id] === job, file.hls === hls else { return }
            file.hls = nil
            switch result {
            case .success(let saved):
                self.fileDone(job, file, saved)
            case .failure(let failure) where failure.code == "UNSUPPORTED":
                self.startFallback(job, file, first: failure)
            case .failure(let failure):
                file.bytes = 0
                self.skipOrFail(job, file, failure)
            }
        })
    }

    private func startFallback(_ job: GalleryDownloadJob, _ file: GalleryActiveFile, first: GalleryDownloadFailure) {
        let fallback = GalleryHLSFallback(spec: file.spec, dir: job.dir, queue: queue)
        file.fallback = fallback
        file.bytes = 0
        fallback.start(progress: { [weak self] fraction in
            guard let self, self.jobs[job.id] === job, file.fallback === fallback else { return }
            file.fraction = fraction * 0.98
            self.emit(job, force: false)
        }, completion: { [weak self] result in
            guard let self, self.jobs[job.id] === job, file.fallback === fallback else { return }
            file.fallback = nil
            switch result {
            case .success(let saved):
                self.fileDone(job, file, saved)
            case .failure(let failure):
                // Both routes' reasons, so the message names each step that failed (owner 2026-12-11: only "couldn't
                // be copied to MP4" was shown, and why the first route refused was lost).
                let both = failure.code == "UNAVAILABLE" ? first.message : "\(first.message) \(failure.message)"
                // Both routes' details: the AVFoundation route's as they are, the in-app route's as "inApp.<key>".
                var detail = failure.detail
                for (key, value) in first.detail { detail["inApp." + key] = value }
                self.skipOrFail(job, file, GalleryDownloadFailure(message: both, code: failure.code, detail: detail))
            }
        })
    }

    // MARK: URLSessionDownloadDelegate (on `queue`)

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                    totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        let key = slot(downloadTask, session)
        guard case let (ref, file)? = activeFile(key), file.failure == nil else { return }
        let job = ref.job
        let name = file.spec.name
        if ref.range != nil, let ranged = file.ranged {
            return chunkData(job, file, ranged, downloadTask, key, totalBytesWritten)
        }
        if let http = downloadTask.response as? HTTPURLResponse, !(200 ... 299).contains(http.statusCode) {
            let status = http.statusCode
            let message = "\(name): the server answered HTTP \(status)\(Self.retryAfter(http))"
            file.failure = GalleryDownloadFailure(message: message, code: "HTTP_\(status)", detail: ["http": String(status)])
            downloadTask.cancel()
            return
        }
        if totalBytesWritten > GalleryDownloadStore.maxFileBytes || totalBytesExpectedToWrite > GalleryDownloadStore.maxFileBytes {
            file.failure = GalleryDownloadStore.tooLarge(name)
            downloadTask.cancel()
            return
        }
        if bytesWritten == totalBytesWritten, totalBytesExpectedToWrite > 0,
           let full = GalleryDownloadStore.spaceCheck(name, needed: totalBytesExpectedToWrite, in: job.dir) {
            file.failure = full
            downloadTask.cancel()
            return
        }
        file.fraction = totalBytesExpectedToWrite > 0 ? min(1, Double(totalBytesWritten) / Double(totalBytesExpectedToWrite)) : 0
        file.bytes = totalBytesWritten
        emit(job, force: false)
    }

    /// A chunk's bytes: its first reply says the file's size (the other chunks start then) or, with a 200 to the very
    /// first chunk, that this server has no ranges: that request is then simply the whole file.
    private func chunkData(_ job: GalleryDownloadJob, _ file: GalleryActiveFile, _ ranged: GalleryRangedFile,
                           _ task: URLSessionDownloadTask, _ id: Int, _ written: Int64) {
        let name = file.spec.name
        guard let http = task.response as? HTTPURLResponse else { return }
        if http.statusCode == 200, ranged.total == nil {
            toWhole(job, file, task, id)
            file.bytes = written
            return emit(job, force: false)
        }
        guard http.statusCode == 206 else {
            let status = http.statusCode
            let message = status == 200 ? "\(name): the server ignored a byte range" : "\(name): the server answered HTTP \(status)\(Self.retryAfter(http))"
            file.failure = GalleryDownloadFailure(message: message, code: status == 200 ? "NETWORK" : "HTTP_\(status)", detail: ["http": String(status)])
            return task.cancel()
        }
        guard let reply = GalleryDownloadPlan.contentRange(http.value(forHTTPHeaderField: "Content-Range")) else {
            file.failure = GalleryDownloadFailure(message: "\(name): a byte range came back without its size", code: "NETWORK")
            return task.cancel()
        }
        if let total = ranged.total, total != reply.total {
            // The site now serves another file under this address: the saved chunks are worthless.
            GalleryRangedFile.removeChunks(name, in: job.dir)
            file.failure = GalleryDownloadFailure(message: "\(name): the file changed on the server while it downloaded", code: "NETWORK")
            return task.cancel()
        }
        if ranged.total == nil {
            if let failure = takeSize(file, ranged, id, reply, http, job.dir) {
                file.failure = failure
                return task.cancel()
            }
            ranged.received[id] = written
            file.bytes = ranged.bytes
            file.fraction = Double(file.bytes) / Double(reply.total)
            emit(job, force: false)
            return pump(job) // the other chunks start now, while this one still arrives
        }
        ranged.received[id] = written
        file.bytes = ranged.bytes
        if let total = ranged.total { file.fraction = min(1, Double(file.bytes) / Double(total)) }
        emit(job, force: false)
    }

    /// The first chunk's reply: the file's size, and the chunks still to fetch (a failure when it can't be saved).
    private func takeSize(_ file: GalleryActiveFile, _ ranged: GalleryRangedFile, _ id: Int,
                          _ reply: (range: ClosedRange<Int64>, total: Int64), _ http: HTTPURLResponse?,
                          _ dir: URL) -> GalleryDownloadFailure? {
        let name = file.spec.name
        if reply.total > GalleryDownloadStore.maxFileBytes { return GalleryDownloadStore.tooLarge(name) }
        // The join deletes each chunk once it is copied: the file plus one chunk (GalleryRangedFile.stitch).
        if let full = GalleryDownloadStore.spaceCheck(name, needed: reply.total + GalleryDownloadPlan.maxChunkBytes, in: dir) { return full }
        if http?.mimeType?.lowercased() == "text/html" {
            return GalleryDownloadFailure(message: "\(name): the server sent a web page instead of the file", code: "HTML")
        }
        ranged.total = reply.total
        ranged.inFlight[id] = reply.range
        let have = ranged.saved + Array(ranged.inFlight.values)
        ranged.pending = GalleryDownloadPlan.missing(total: reply.total, have: have, connections: ranged.connections)
        return nil
    }

    /// No byte ranges on this server (a 200 to the first chunk): that request is the whole file.
    private func toWhole(_ job: GalleryDownloadJob, _ file: GalleryActiveFile, _ task: URLSessionDownloadTask, _ key: Int) {
        file.ranged = nil
        file.task = task
        file.taskSlot = key
        byTask[key] = GalleryTaskRef(job: job, index: file.index, range: nil)
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        // The temporary file is deleted when this returns: it is moved into place here.
        let key = slot(downloadTask, session)
        guard case let (ref, file)? = activeFile(key) else {
            // Only the background session outlives a run of the app (an in-app task's file has no job left to take it).
            if session !== liveSession { placeOrphan(downloadTask, at: location) }
            return
        }
        guard file.failure == nil else { return }
        let spec = file.spec
        if ref.range != nil, let ranged = file.ranged {
            let http = downloadTask.response as? HTTPURLResponse
            if http?.statusCode == 200, ranged.total == nil {
                toWhole(ref.job, file, downloadTask, key)
            } else {
                return saveChunk(ref, file, ranged, downloadTask, key, location)
            }
        }
        do {
            file.placed = try GalleryDownloadStore.place(location, response: downloadTask.response, into: ref.job.dir, spec: spec)
        } catch let failure as GalleryDownloadFailure {
            file.failure = failure
        } catch {
            file.failure = GalleryDownloadFailure.saveFailed("\(spec.name): could not be saved (\(error.localizedDescription))", error)
        }
    }

    /// A chunk landed: kept as its hidden file when it is exactly the range its reply named (else it is tried again).
    private func saveChunk(_ ref: GalleryTaskRef, _ file: GalleryActiveFile, _ ranged: GalleryRangedFile,
                           _ task: URLSessionDownloadTask, _ key: Int, _ location: URL) {
        let http = task.response as? HTTPURLResponse
        let reply = GalleryDownloadPlan.contentRange(http?.value(forHTTPHeaderField: "Content-Range"))
        if ranged.total == nil, let reply, let failure = takeSize(file, ranged, key, reply, http, ref.job.dir) {
            file.failure = failure
            return
        }
        let size = ((try? FileManager.default.attributesOfItem(atPath: location.path))?[.size] as? NSNumber)?.int64Value ?? 0
        guard http?.statusCode == 206, let total = ranged.total, let range = reply?.range ?? ref.range,
              (reply?.total ?? total) == total, size == GalleryRangedFile.length(range) else { return }
        let dest = ref.job.dir.appendingPathComponent(GalleryDownloadPlan.chunkName(file.spec.name, total: total, range), isDirectory: false)
        do {
            try? FileManager.default.removeItem(at: dest)
            try FileManager.default.moveItem(at: location, to: dest)
            ranged.saved.append(range)
            ranged.landed.insert(key)
        } catch {
            file.failure = GalleryDownloadFailure.saveFailed("\(file.spec.name): could not be saved (\(error.localizedDescription))", error)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        let taskKey = slot(task, session)
        guard case let (ref, file)? = activeFile(taskKey) else {
            byTask.removeValue(forKey: taskKey)
            if let key = Self.key(task.taskDescription), orphans[key] === task { orphans.removeValue(forKey: key) }
            return
        }
        byTask.removeValue(forKey: taskKey)
        let job = ref.job
        let name = file.spec.name
        if ref.range != nil, let ranged = file.ranged {
            return chunkEnded(job, file, ranged, taskKey, error)
        }
        file.task = nil
        if let failure = file.failure { return fail(job, failure, at: file.index) }
        if let error {
            let detail = GalleryDownloadFailure.describe(error)
            let message = "\(name): download failed (\(error.localizedDescription))"
            return fail(job, GalleryDownloadFailure(message: message, code: "NETWORK", detail: detail), at: file.index)
        }
        guard let saved = file.placed else {
            return fail(job, GalleryDownloadFailure(message: "\(name): the download produced no file", code: "NETWORK"), at: file.index)
        }
        fileDone(job, file, saved)
    }

    /// A chunk ended: saved (the file is stitched once every byte is there), or tried again (a dropped connection,
    /// a cut-off reply: 3 tries per chunk, 1 s and 2 s apart), or the download fails (an HTTP error, a 429 with the
    /// site's Retry-After for the page's queue: the saved chunks stay for the resume).
    private func chunkEnded(_ job: GalleryDownloadJob, _ file: GalleryActiveFile, _ ranged: GalleryRangedFile,
                            _ id: Int, _ error: (any Error)?) {
        let range = ranged.inFlight.removeValue(forKey: id)
        ranged.tasks.removeValue(forKey: id)
        ranged.received.removeValue(forKey: id)
        let landed = ranged.landed.remove(id) != nil
        if let failure = file.failure { return fail(job, failure, at: file.index) }
        guard landed else {
            guard let range else { return pump(job) }
            let tries = (ranged.tries[range] ?? 0) + 1
            ranged.tries[range] = tries
            guard tries < 3 else {
                let detail = error.map { GalleryDownloadFailure.describe($0) } ?? [:]
                let why = error?.localizedDescription ?? "a chunk arrived cut short"
                let message = "\(file.spec.name): download failed (\(why))"
                return fail(job, GalleryDownloadFailure(message: message, code: "NETWORK", detail: detail), at: file.index)
            }
            queue.asyncAfter(deadline: .now() + Double(tries)) { [weak self] in
                guard let self, self.jobs[job.id] === job, job.active[file.index] === file, file.ranged === ranged else { return }
                ranged.pending.insert(range, at: 0)
                self.pump(job)
            }
            return
        }
        file.bytes = ranged.bytes
        if ranged.done { return stitch(job, file) }
        pump(job)
    }

    /// iOS delivered every event of a wake-up for finished background transfers.
    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        DispatchQueue.main.async { MainActor.assumeIsolated { GalleryBackgroundEvents.finish(Self.sessionId) } }
    }
}
