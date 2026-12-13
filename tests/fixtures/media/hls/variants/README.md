HLS stream classes made locally with ffmpeg 8.1 (testsrc2 640x360 30 fps + a 440 Hz sine, 6 s; no site involved),
for tests/gallery-hls-variants.test.ts. Playlists only, plus the HEVC init sections:

- ts/      MPEG-TS pieces (`-hls_segment_type mpegts`)
- fmp4/    fMP4 pieces with EXT-X-MAP (`-hls_segment_type fmp4`)
- aes/     AES-128 encrypted TS (`-hls_key_info_file`; the app refuses it as PROTECTED)
- br/      one file, EXT-X-BYTERANGE pieces (`-hls_flags single_file`)
- sep/     multivariant + a separate sound rendition (`-var_stream_map "v:0,agroup:aud a:0,agroup:aud,default:yes"`)
- ladder/  multivariant, two rungs 640x360 / 320x180 with muxed sound
- hev1/    fMP4 HEVC tagged hev1 (init.mp4) and the same encode tagged hvc1 (init-hvc1.mp4, `-tag:v hvc1`)
- ladder4/  multivariant, four rungs 2560x1440 / 1920x1080 / 1280x720 / 640x360 (H.264 + AAC, 2 s, 1 s MPEG-TS pieces named .m2ts so the
            TypeScript config never picks them up), listed
            lowest first like real sites; its BANDWIDTH / AVERAGE-BANDWIDTH are what a real ladder declares (Apple's HLS
            authoring numbers), not these tiny encodes. tests/media-quality.test.ts, tests/shell/ero-quality.shell.ts
- upscaled-1440.mp4  640x360 testsrc2 scaled up to 2560x1440 and encoded at 300 kb/s (165 kb/s real): "1440p in name
            only" (bits per pixel ~0.002), for the soft check
- plain-360.mp4  an honest 640x360 H.264 file (600 kb/s) that a site could list as "1080p": the decode corrects it
