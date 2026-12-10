/**
 * In-page video sharpener for low-resolution feed videos: a WebGL2 port of AMD FidelityFX Super Resolution 1 (FSR1).
 * Pass 1, EASU (edge-adaptive spatial upsampling), scales the video frame to the canvas's device-pixel size; pass 2,
 * RCAS (robust contrast-adaptive sharpening, with its noise-aware limiter on) sharpens the result. The <video> stays
 * in place (audio, controls, time); a pointer-events:none canvas right after it covers it visually.
 *
 * The shader math is ported from ffx_fsr1.h (FidelityFX FSR 1.0.2, https://github.com/GPUOpen-Effects/FidelityFX-FSR):
 *   Copyright (c) 2021 Advanced Micro Devices, Inc. All rights reserved.
 *   Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
 *   documentation files (the "Software"), to deal in the Software without restriction, including without limitation
 *   the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
 *   permit persons to whom the Software is furnished to do so, subject to the following conditions:
 *   The above copyright notice and this permission notice shall be included in all copies or substantial portions of
 *   the Software.
 *   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
 *   WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS
 *   OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
 *   OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 *
 * Needs a CORS-clean video (same origin, or crossorigin="anonymous" set BEFORE src plus Access-Control-Allow-Origin on
 * the response); otherwise texture upload throws SecurityError and the sharpener returns null / switches itself off.
 */

export interface Sharpener { stop(): void; readonly active: boolean }

type Fit = 'contain' | 'cover';

/** Where a vw x vh frame lands inside a cw x ch box under object-fit (centred, object-position 50% 50%). */
export function fitRect(vw: number, vh: number, cw: number, ch: number, fit: Fit): { x: number; y: number; w: number; h: number } {
  if (!(vw > 0 && vh > 0 && cw > 0 && ch > 0)) return { x: 0, y: 0, w: 0, h: 0 };
  const s = fit === 'cover' ? Math.max(cw / vw, ch / vh) : Math.min(cw / vw, ch / vh);
  const w = vw * s;
  const h = vh * s;
  return { x: (cw - w) / 2, y: (ch - h) / 2, w, h };
}

/** The canvas backing size for a host of hostW x hostH CSS px: device pixels, longest side capped at maxLong. */
export function canvasSize(hostW: number, hostH: number, dpr: number, maxLong = 2560): { w: number; h: number } {
  if (!(hostW > 0 && hostH > 0)) return { w: 0, h: 0 };
  const d = dpr > 0 && Number.isFinite(dpr) ? dpr : 1;
  const long = Math.max(hostW, hostH) * d;
  const k = long > maxLong ? (maxLong / long) * d : d;
  return { w: Math.max(1, Math.min(maxLong, Math.round(hostW * k))), h: Math.max(1, Math.min(maxLong, Math.round(hostH * k))) };
}

const VERT = `#version 300 es
void main(){vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));gl_Position=vec4(p*2.0-1.0,0.0,1.0);}`;

// EASU, luma-directed 12-tap kernel. Positions are top-down canvas pixels; u_rect = the video's object-fit rect.
const EASU = `#version 300 es
precision highp float;precision highp int;
uniform sampler2D u_src;uniform vec2 u_srcSize;uniform vec4 u_rect;uniform float u_canvasH;
out vec4 o;
vec3 T(ivec2 p){return texelFetch(u_src,clamp(p,ivec2(0),ivec2(u_srcSize)-1),0).rgb;}
float L(vec3 c){return c.b*0.5+(c.r*0.5+c.g);}
void S(inout vec2 dir,inout float len,float w,float lA,float lB,float lC,float lD,float lE){
 float lenX=max(abs(lD-lC),abs(lC-lB));float dirX=lD-lB;dir.x+=dirX*w;
 lenX=clamp(abs(dirX)/max(lenX,1e-5),0.0,1.0);lenX*=lenX;len+=lenX*w;
 float lenY=max(abs(lE-lC),abs(lC-lA));float dirY=lE-lA;dir.y+=dirY*w;
 lenY=clamp(abs(dirY)/max(lenY,1e-5),0.0,1.0);lenY*=lenY;len+=lenY*w;}
void A(inout vec3 aC,inout float aW,vec2 off,vec2 dir,vec2 len2,float lob,float clp,vec3 c){
 vec2 v=vec2(dot(off,dir),dot(off,vec2(-dir.y,dir.x)))*len2;float d2=min(dot(v,v),clp);
 float wB=0.4*d2-1.0;float wA=lob*d2-1.0;wB*=wB;wA*=wA;wB=1.5625*wB-0.5625;float w=wB*wA;aW+=w;aC+=w*c;}
void main(){
 vec2 q=vec2(gl_FragCoord.x,u_canvasH-gl_FragCoord.y)-u_rect.xy;
 if(q.x<0.0||q.y<0.0||q.x>=u_rect.z||q.y>=u_rect.w)discard;
 vec2 pp=q*(u_srcSize/u_rect.zw)-0.5;vec2 fp=floor(pp);pp-=fp;ivec2 i=ivec2(fp);
 vec3 b=T(i+ivec2(0,-1)),c=T(i+ivec2(1,-1)),e=T(i+ivec2(-1,0)),f=T(i),g=T(i+ivec2(1,0)),h=T(i+ivec2(2,0));
 vec3 ii=T(i+ivec2(-1,1)),j=T(i+ivec2(0,1)),k=T(i+ivec2(1,1)),l=T(i+ivec2(2,1)),n=T(i+ivec2(0,2)),oo=T(i+ivec2(1,2));
 float bL=L(b),cL=L(c),eL=L(e),fL=L(f),gL=L(g),hL=L(h),iL=L(ii),jL=L(j),kL=L(k),lL=L(l),nL=L(n),oL=L(oo);
 vec2 dir=vec2(0.0);float len=0.0;
 S(dir,len,(1.0-pp.x)*(1.0-pp.y),bL,eL,fL,gL,jL);S(dir,len,pp.x*(1.0-pp.y),cL,fL,gL,hL,kL);
 S(dir,len,(1.0-pp.x)*pp.y,fL,iL,jL,kL,nL);S(dir,len,pp.x*pp.y,gL,jL,kL,lL,oL);
 vec2 d2=dir*dir;float dirR=d2.x+d2.y;bool zro=dirR<(1.0/32768.0);dirR=zro?1.0:inversesqrt(dirR);
 dir.x=zro?1.0:dir.x;dir*=dirR;len=len*0.5;len*=len;
 float stretch=dot(dir,dir)/max(abs(dir.x),abs(dir.y));vec2 len2=vec2(1.0+(stretch-1.0)*len,1.0-0.5*len);
 float lob=0.5-0.29*len;float clp=1.0/lob;
 vec3 mn=min(min(f,g),min(j,k)),mx=max(max(f,g),max(j,k));vec3 aC=vec3(0.0);float aW=0.0;
 A(aC,aW,vec2(0,-1)-pp,dir,len2,lob,clp,b);A(aC,aW,vec2(1,-1)-pp,dir,len2,lob,clp,c);
 A(aC,aW,vec2(-1,1)-pp,dir,len2,lob,clp,ii);A(aC,aW,vec2(0,1)-pp,dir,len2,lob,clp,j);
 A(aC,aW,vec2(0,0)-pp,dir,len2,lob,clp,f);A(aC,aW,vec2(-1,0)-pp,dir,len2,lob,clp,e);
 A(aC,aW,vec2(1,1)-pp,dir,len2,lob,clp,k);A(aC,aW,vec2(2,1)-pp,dir,len2,lob,clp,l);
 A(aC,aW,vec2(2,0)-pp,dir,len2,lob,clp,h);A(aC,aW,vec2(1,0)-pp,dir,len2,lob,clp,g);
 A(aC,aW,vec2(1,2)-pp,dir,len2,lob,clp,oo);A(aC,aW,vec2(0,2)-pp,dir,len2,lob,clp,n);
 o=vec4(min(mx,max(mn,aC/aW)),1.0);}`;

// RCAS with FSR_RCAS_DENOISE. Reads the EASU result; u_b = inclusive pixel bounds of the video rect (GL coords).
const RCAS = `#version 300 es
precision highp float;precision highp int;
uniform sampler2D u_src;uniform ivec4 u_b;uniform float u_con;
out vec4 o;
vec3 T(ivec2 p){return texelFetch(u_src,clamp(p,u_b.xy,u_b.zw),0).rgb;}
float L(vec3 c){return c.b*0.5+(c.r*0.5+c.g);}
void main(){
 ivec2 p=ivec2(gl_FragCoord.xy);
 vec3 b=T(p+ivec2(0,1)),d=T(p+ivec2(-1,0)),e=T(p),f=T(p+ivec2(1,0)),h=T(p+ivec2(0,-1));
 float bL=L(b),dL=L(d),eL=L(e),fL=L(f),hL=L(h);
 float nz=0.25*(bL+dL+fL+hL)-eL;
 float rg=max(max(max(bL,dL),eL),max(fL,hL))-min(min(min(bL,dL),eL),min(fL,hL));
 nz=clamp(abs(nz)/max(rg,1e-5),0.0,1.0);nz=-0.5*nz+1.0;
 vec3 mn4=min(min(b,d),min(f,h)),mx4=max(max(b,d),max(f,h));
 vec3 hitMin=min(mn4,e)/(4.0*max(mx4,vec3(1e-5)));
 vec3 hitMax=(1.0-max(mx4,e))/min(4.0*mn4-4.0,vec3(-1e-5));
 vec3 lobeRGB=max(-hitMin,hitMax);
 float lobe=max(-0.1875,min(max(lobeRGB.r,max(lobeRGB.g,lobeRGB.b)),0.0))*u_con*nz;
 o=vec4((lobe*(b+d+h+f)+e)/(4.0*lobe+1.0),1.0);}`;

const SLOW_MS = 12;
const WINDOW = 30;
/** Re-measure for 30 frames every this many drawn frames (a measured frame waits for the GPU: 1 pixel readback). */
const REMEASURE_EVERY = 600;
const WARMUP = 3;

/**
 * Starts sharpening `video` inside `host` (a positioned element the video fills). Returns null when it can't run.
 * The returned object also carries diagnostics outside the Sharpener contract: `frameMs` (average GPU+JS time of the
 * last 30 measured frames, NaN before) and `reason` (why it stopped: '', 'stopped', 'slow', 'lost', 'res', 'cors').
 */
export function sharpenVideo(video: HTMLVideoElement, host: HTMLElement, opts?: { maxShortSide?: number; sharpness?: number }): Sharpener | null {
  const maxShort = opts?.maxShortSide ?? 720;
  const con = Math.pow(2, -Math.max(0, opts?.sharpness ?? 0.25));
  if (window.matchMedia?.('(prefers-reduced-data: reduce)').matches) return null;
  if (video.videoWidth > 0 && Math.min(video.videoWidth, video.videoHeight) > maxShort) return null;
  const canvas = document.createElement('canvas');
  canvas.className = 'tn-m-sharp';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;background:transparent';
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false });
  if (!gl) return null;

  const shader = (type: number, src: string): WebGLShader | null => {
    const s = gl.createShader(type);
    if (!s) return null;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
  };
  const program = (frag: string): WebGLProgram | null => {
    const v = shader(gl.VERTEX_SHADER, VERT);
    const f = shader(gl.FRAGMENT_SHADER, frag);
    const p = gl.createProgram();
    if (!v || !f || !p) return null;
    gl.attachShader(p, v);
    gl.attachShader(p, f);
    gl.linkProgram(p);
    gl.deleteShader(v);
    gl.deleteShader(f);
    return gl.getProgramParameter(p, gl.LINK_STATUS) ? p : null;
  };
  const easu = program(EASU);
  const rcas = program(RCAS);
  const srcTex = gl.createTexture();
  const midTex = gl.createTexture();
  const fbo = gl.createFramebuffer();
  const lose = gl.getExtension('WEBGL_lose_context');
  const freeGl = (): void => {
    gl.deleteProgram(easu);
    gl.deleteProgram(rcas);
    gl.deleteTexture(srcTex);
    gl.deleteTexture(midTex);
    gl.deleteFramebuffer(fbo);
    lose?.loseContext();
  };
  if (!easu || !rcas || !srcTex || !midTex || !fbo) {
    freeGl();
    return null;
  }
  const uE = { src: gl.getUniformLocation(easu, 'u_src'), size: gl.getUniformLocation(easu, 'u_srcSize'), rect: gl.getUniformLocation(easu, 'u_rect'), ch: gl.getUniformLocation(easu, 'u_canvasH') };
  const uR = { src: gl.getUniformLocation(rcas, 'u_src'), b: gl.getUniformLocation(rcas, 'u_b'), con: gl.getUniformLocation(rcas, 'u_con') };
  const setupTex = (t: WebGLTexture): void => {
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  };
  setupTex(srcTex);
  setupTex(midTex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.useProgram(easu);
  gl.uniform1i(uE.src, 0);
  gl.useProgram(rcas);
  gl.uniform1i(uR.src, 0);
  gl.uniform1f(uR.con, con);
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.BLEND);
  gl.clearColor(0, 0, 0, 0);

  // State. Texture storage is (re)allocated only when the video or canvas size changes, never per frame.
  let srcW = 0, srcH = 0, cw = 0, ch = 0;
  let rx = 0, ry = 0, rw = 0, rh = 0;
  let bx0 = 0, by0 = 0, bx1 = -1, by1 = -1;
  let fit: Fit = 'contain';
  let live = true, reason = '', visible = true, frameMs = Number.NaN;
  let rvfc = 0, raf = 0, onceRaf = 0, lastTime = -1;
  let drawn = 0, measureFrom = WARMUP, acc = 0, accN = 0;
  const px = new Uint8Array(4);
  const hasRvfc = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;

  const readFit = (): void => {
    fit = getComputedStyle(video).objectFit === 'cover' ? 'cover' : 'contain';
  };
  const layout = (): void => {
    const r = fitRect(srcW, srcH, cw, ch, fit);
    rx = r.x; ry = r.y; rw = r.w; rh = r.h;
    bx0 = Math.max(0, Math.ceil(rx - 0.5));
    bx1 = Math.min(cw - 1, Math.floor(rx + rw - 0.5));
    // Top-down rows -> GL rows (y up).
    by0 = Math.max(0, ch - 1 - Math.floor(ry + rh - 0.5));
    by1 = Math.min(ch - 1, ch - 1 - Math.ceil(ry - 0.5));
  };
  const resizeCanvas = (): void => {
    const s = canvasSize(host.clientWidth, host.clientHeight, window.devicePixelRatio || 1);
    if (s.w !== cw || s.h !== ch) {
      cw = s.w; ch = s.h;
      canvas.width = cw; canvas.height = ch;
      if (cw > 0 && ch > 0) {
        gl.bindTexture(gl.TEXTURE_2D, midTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, cw, ch, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, midTex, 0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      }
    }
    readFit();
    layout();
    drawSoon();
  };
  const clear = (): void => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, cw, ch);
    gl.clear(gl.COLOR_BUFFER_BIT);
  };

  const draw = (): void => {
    if (!live || cw === 0 || ch === 0 || video.readyState < 2 || video.videoWidth === 0) return;
    const t0 = performance.now();
    if (video.videoWidth !== srcW || video.videoHeight !== srcH) {
      srcW = video.videoWidth; srcH = video.videoHeight;
      gl.bindTexture(gl.TEXTURE_2D, srcTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, srcW, srcH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      layout();
    }
    // Shown smaller than its own size (or nothing to draw): let the plain video show through.
    if (rw < srcW || bx1 < bx0 || by1 < by0) {
      clear();
      return;
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    try {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, video);
    } catch {
      disable('cors');
      return;
    }
    lastTime = video.currentTime;
    gl.viewport(0, 0, cw, ch);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(bx0, by0, bx1 - bx0 + 1, by1 - by0 + 1);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.useProgram(easu);
    gl.uniform2f(uE.size, srcW, srcH);
    gl.uniform4f(uE.rect, rx, ry, rw, rh);
    gl.uniform1f(uE.ch, ch);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.SCISSOR_TEST);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.SCISSOR_TEST);
    gl.bindTexture(gl.TEXTURE_2D, midTex);
    gl.useProgram(rcas);
    gl.uniform4i(uR.b, bx0, by0, bx1, by1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    drawn++;
    if (drawn > measureFrom) {
      // Wait for the GPU so the time covers upload + both passes, not just the JS that queued them.
      gl.readPixels(bx0, by0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      acc += performance.now() - t0;
      if (++accN === WINDOW) {
        frameMs = acc / accN;
        canvas.dataset.frameMs = frameMs.toFixed(2);
        acc = 0; accN = 0; measureFrom = drawn + REMEASURE_EVERY;
        if (frameMs > SLOW_MS) disable('slow');
      }
    }
  };

  const running = (): boolean => live && visible && !document.hidden && !video.paused && !video.ended;
  const onVideoFrame = (): void => {
    rvfc = 0;
    if (!running()) return;
    rvfc = video.requestVideoFrameCallback(onVideoFrame);
    draw();
  };
  const onRaf = (): void => {
    raf = 0;
    if (!running()) return;
    raf = requestAnimationFrame(onRaf);
    if (video.currentTime !== lastTime) draw();
  };
  const onceCb = (): void => {
    onceRaf = 0;
    if (live && visible && !document.hidden) draw();
  };
  /** One draw on the next frame (seek while paused, resize, coming back on screen). */
  function drawSoon(): void {
    if (!onceRaf && live) onceRaf = requestAnimationFrame(onceCb);
  }
  const halt = (): void => {
    if (rvfc) video.cancelVideoFrameCallback(rvfc);
    if (raf) cancelAnimationFrame(raf);
    if (onceRaf) cancelAnimationFrame(onceRaf);
    rvfc = 0; raf = 0; onceRaf = 0;
  };
  const sync = (): void => {
    if (!running()) {
      halt();
      return;
    }
    if (hasRvfc && !rvfc) rvfc = video.requestVideoFrameCallback(onVideoFrame);
    if (!hasRvfc && !raf) raf = requestAnimationFrame(onRaf);
    drawSoon();
  };
  const checkRes = (): void => {
    if (video.videoWidth > 0 && Math.min(video.videoWidth, video.videoHeight) > maxShort) disable('res');
    else resizeCanvas();
  };
  const onEmptied = (): void => {
    // A new source: never leave the old video's last frame over the new one.
    lastTime = -1;
    if (cw > 0) clear();
  };
  const onDocVis = (): void => {
    sync();
  };
  const onLost = (): void => {
    disable('lost');
  };

  const ro = new ResizeObserver(resizeCanvas);
  const io = new IntersectionObserver((entries) => {
    for (const en of entries) visible = en.isIntersecting;
    sync();
  });
  // Class/style changes (e.g. an .is-tall switch to cover) may change object-fit; swipe transforms land here too, so
  // only redraw when the fit really changed.
  const mo = new MutationObserver(() => {
    const was = fit;
    readFit();
    if (fit !== was) {
      layout();
      drawSoon();
    }
  });
  const videoEvents: [string, () => void][] = [
    ['play', sync], ['playing', sync], ['pause', sync], ['ended', sync], ['seeked', drawSoon], ['loadeddata', drawSoon],
    ['loadedmetadata', checkRes], ['resize', checkRes], ['emptied', onEmptied],
  ];

  function disable(why: string): void {
    if (!live) return;
    live = false;
    reason = why;
    halt();
    ro.disconnect();
    io.disconnect();
    mo.disconnect();
    for (const [name, fn] of videoEvents) video.removeEventListener(name, fn);
    document.removeEventListener('visibilitychange', onDocVis);
    canvas.removeEventListener('webglcontextlost', onLost);
    freeGl();
    canvas.remove();
  }

  // Refuse up front when the frame is already there and tainted (cross-origin without CORS).
  if (video.readyState >= 2 && video.videoWidth > 0) {
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    } catch {
      freeGl();
      return null;
    }
  }

  video.after(canvas);
  canvas.addEventListener('webglcontextlost', onLost);
  for (const [name, fn] of videoEvents) video.addEventListener(name, fn);
  document.addEventListener('visibilitychange', onDocVis);
  ro.observe(host);
  io.observe(host);
  mo.observe(video, { attributes: true, attributeFilter: ['class', 'style'] });
  mo.observe(host, { attributes: true, attributeFilter: ['class', 'style'] });
  resizeCanvas();
  sync();

  const api = {
    stop(): void {
      disable('stopped');
    },
    get active(): boolean {
      return live;
    },
    get frameMs(): number {
      return frameMs;
    },
    get reason(): string {
      return reason;
    },
  };
  return api;
}
