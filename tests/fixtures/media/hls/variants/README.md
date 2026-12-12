HLS stream classes made locally with ffmpeg 8.1 (testsrc2 640x360 30 fps + a 440 Hz sine, 6 s; no site involved),
for tests/gallery-hls-variants.test.ts. Playlists only, plus the HEVC init sections:

- ts/      MPEG-TS pieces (`-hls_segment_type mpegts`)
- fmp4/    fMP4 pieces with EXT-X-MAP (`-hls_segment_type fmp4`)
- aes/     AES-128 encrypted TS (`-hls_key_info_file`; the app refuses it as PROTECTED)
- br/      one file, EXT-X-BYTERANGE pieces (`-hls_flags single_file`)
- sep/     multivariant + a separate sound rendition (`-var_stream_map "v:0,agroup:aud a:0,agroup:aud,default:yes"`)
- ladder/  multivariant, two rungs 640x360 / 320x180 with muxed sound
- hev1/    fMP4 HEVC tagged hev1 (init.mp4) and the same encode tagged hvc1 (init-hvc1.mp4, `-tag:v hvc1`)
