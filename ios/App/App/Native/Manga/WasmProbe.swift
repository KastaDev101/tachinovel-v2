//
//  WasmProbe.swift — can JavaScriptCore run WebAssembly without JIT? (manhwa plan §5, the engine decision.)
//
//  Runs the 170-byte probe module (the same bytes as src/core/manga/wasm-probe.ts PROBE_WASM; a test keeps them equal)
//  in a FRESH JSContext made like the core's (own JSVirtualMachine, own serial queue): validate, compile, add, a spin
//  loop timed per million iterations, memory growth to 16 pages, and the promise API. The core asks for it through
//  `__native.wasmProbe(cb)` (diagnostics.wasmProbe, More › Developer › WebAssembly Probe) and runs the same checks in its
//  own context. Result: WasmProbeResult JSON (src/core/manga/contract.ts). No network, no files.
//

import Foundation
@preconcurrency import JavaScriptCore

enum WasmProbe {
    private static let queue = DispatchQueue(label: "app.tachinovel.wasm-probe", qos: .userInitiated)

    static let bytes: [UInt8] = [
        0, 97, 115, 109, 1, 0, 0, 0, 1, 16, 3, 96, 2, 127, 127, 1, 127, 96, 1, 127, 1, 127, 96, 0, 1, 127, 3, 6, 5, 0, 1, 1, 2, 1,
        5, 5, 1, 1, 1, 128, 4, 7, 46, 6, 3, 97, 100, 100, 0, 0, 4, 115, 112, 105, 110, 0, 1, 4, 103, 114, 111, 119, 0, 2, 5, 112,
        97, 103, 101, 115, 0, 3, 5, 116, 111, 117, 99, 104, 0, 4, 6, 109, 101, 109, 111, 114, 121, 2, 0, 10, 79, 5, 7, 0, 32, 0,
        32, 1, 106, 11, 42, 1, 1, 127, 2, 64, 3, 64, 32, 0, 69, 13, 1, 32, 1, 65, 31, 108, 32, 0, 106, 32, 1, 65, 3, 118, 115, 33,
        1, 32, 0, 65, 1, 107, 33, 0, 12, 0, 11, 11, 32, 1, 11, 6, 0, 32, 0, 64, 0, 11, 4, 0, 63, 0, 11, 14, 0, 32, 0, 32, 0, 54,
        2, 0, 32, 0, 40, 2, 0, 11,
    ]

    /// The probe in JS: `__probeBytes` (an array) is set before it runs; it leaves its result JSON in `__probeResult`
    /// (the sync part at once, the promise check when the microtasks drain, i.e. before evaluateScript returns).
    private static let script = """
    (function () {
      var r = { context: 'fresh', supported: false, hasGlobal: typeof WebAssembly === 'object', asyncInstantiate: 'not-run' };
      function done() { globalThis.__probeResult = JSON.stringify(r); }
      if (!r.hasGlobal) { r.error = 'WebAssembly is not defined in this context'; return done(); }
      function ref(n) { var acc = 0; for (var i = n; i > 0; i--) acc = (Math.imul(acc, 31) + i) ^ (acc >>> 3); return acc | 0; }
      try {
        var bytes = new Uint8Array(globalThis.__probeBytes);
        r.validate = WebAssembly.validate(bytes);
        var t0 = Date.now();
        var x = new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports;
        r.compileMs = Date.now() - t0;
        r.addOk = x.add(2, 40) === 42;
        r.spinOk = x.spin(1000) === ref(1000);
        var n = 1000000, ms = 0;
        for (;;) { var s = Date.now(); x.spin(n); ms = Date.now() - s; if (ms >= 50 || n >= 64000000) break; n *= 4; }
        r.iterations = n;
        r.msPer1M = Math.round(ms / (n / 1000000) * 1000) / 1000;
        var start = x.pages(), ok = true;
        for (var k = 0; k < 15; k++) {
          if (x.grow(16) < 0) { ok = false; break; }
          var last = x.pages() * 65536 - 8;
          if (x.touch(last) !== last) ok = false;
        }
        r.memory = { startPages: start, endPages: x.pages(), touchOk: ok };
        r.supported = r.validate && r.addOk && r.spinOk && ok;
      } catch (e) { r.error = String(e && e.name ? e.name + ': ' + e.message : e); }
      done();
      try {
        WebAssembly.instantiate(new Uint8Array(globalThis.__probeBytes)).then(function (m) {
          r.asyncInstantiate = m.instance.exports.add(1, 2) === 3 ? 'ok' : 'failed'; done();
        }, function (e) { r.asyncInstantiate = 'failed'; if (!r.error) r.error = 'instantiate: ' + String(e); done(); });
      } catch (e) { r.asyncInstantiate = 'failed'; done(); }
    })();
    """

    /// Runs on the probe's own queue; `completion` gets WasmProbeResult JSON there (never on the main or core queue).
    static func run(completion: @escaping @Sendable (String) -> Void) {
        queue.async {
            completion(probe())
        }
    }

    private static func probe() -> String {
        // Same binding as CoreHost.boot (JSC's initializers are not nullability-annotated).
        let vm: JSVirtualMachine? = JSVirtualMachine()
        let created: JSContext? = vm.flatMap { JSContext(virtualMachine: $0) }
        guard let ctx = created else {
            return failure("A JavaScriptCore context could not be created")
        }
        ctx.name = "TachiNovel WASM Probe"
        var thrown: String?
        ctx.exceptionHandler = { _, exception in thrown = exception?.toString() }
        ctx.setObject(bytes.map { NSNumber(value: $0) }, forKeyedSubscript: "__probeBytes" as NSString)
        _ = ctx.evaluateScript(script)
        if let json = ctx.objectForKeyedSubscript("__probeResult")?.toString(), json.hasPrefix("{") {
            return json
        }
        return failure(thrown ?? "The probe script did not finish")
    }

    private static func failure(_ message: String) -> String {
        let obj: [String: Any] = ["context": "fresh", "supported": false, "hasGlobal": false, "error": message]
        let data = (try? JSONSerialization.data(withJSONObject: obj)) ?? Data("{}".utf8)
        return String(data: data, encoding: .utf8) ?? "{}"
    }
}
