import { useEffect, useRef } from 'react';

export type FeltTheme = 'neutral' | 'up' | 'down' | 'frisch';

interface FeltBackgroundProps {
  theme: FeltTheme;
}

interface Palette {
  c1: [number, number, number];
  c2: [number, number, number];
  c3: [number, number, number];
  css1: string;
  css2: string;
  css3: string;
}

const PALETTES: Record<FeltTheme, Palette> = {
  neutral: {
    c1: [0.04, 0.22, 0.16],
    c2: [0.08, 0.39, 0.28],
    c3: [0.16, 0.56, 0.40],
    css1: '#093829',
    css2: '#146349',
    css3: '#1f8a65',
  },
  up: {
    c1: [0.24, 0.05, 0.08],
    c2: [0.46, 0.10, 0.14],
    c3: [0.72, 0.20, 0.22],
    css1: '#3d0d14',
    css2: '#751a24',
    css3: '#b83338',
  },
  down: {
    c1: [0.04, 0.15, 0.24],
    c2: [0.08, 0.30, 0.44],
    c3: [0.14, 0.48, 0.66],
    css1: '#0a263d',
    css2: '#144d70',
    css3: '#247aa8',
  },
  frisch: {
    c1: [0.14, 0.07, 0.24],
    c2: [0.26, 0.12, 0.42],
    c3: [0.46, 0.25, 0.72],
    css1: '#24123d',
    css2: '#421f6b',
    css3: '#7540b8',
  },
};

const VERTEX_SHADER = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;

uniform float u_time;
uniform vec2 u_res;
uniform vec3 u_c1;
uniform vec3 u_c2;
uniform vec3 u_c3;

void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * u_res) / min(u_res.x, u_res.y);
  float dist = length(uv);
  float angle = atan(uv.y, uv.x);
  float swirl = angle + 2.4 * exp(-dist * 1.15) + u_time * 0.18;

  vec2 p = vec2(cos(swirl), sin(swirl)) * dist * 2.4;

  // Domain-warped swirling liquid felt (Balatro-inspired)
  for (int i = 0; i < 4; i++) {
    float fi = float(i) + 1.0;
    p += vec2(
      sin(p.y * 1.35 * fi + u_time * 0.45 + fi),
      cos(p.x * 1.35 * fi - u_time * 0.38 - fi)
    ) * (0.42 / fi);
  }

  float wave = 0.5 + 0.5 * sin(p.x * 1.8 + p.y * 1.6 - u_time * 0.5);
  float wave2 = 0.5 + 0.5 * cos(p.x * 1.2 - p.y * 2.1 + u_time * 0.35);

  vec3 col = mix(u_c1, u_c2, smoothstep(0.15, 0.85, wave));
  col = mix(col, u_c3, smoothstep(0.45, 0.95, wave2) * 0.55);

  // Subtle gold/velvet sheen + edge vignette
  float sheen = smoothstep(0.75, 1.0, wave * wave2) * 0.12;
  col += vec3(0.96, 0.72, 0.18) * sheen;
  float vignette = smoothstep(1.35, 0.25, dist);
  col *= mix(0.45, 1.0, vignette);

  outColor = vec4(col, 1.0);
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export function FeltBackground({ theme }: FeltBackgroundProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const themeRef = useRef<FeltTheme>(theme);
  themeRef.current = theme;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let rafId = 0;
    let disposed = false;

    const resize = () => {
      if (!canvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.max(1, Math.floor(window.innerWidth * dpr));
      canvas.height = Math.max(1, Math.floor(window.innerHeight * dpr));
    };

    resize();
    window.addEventListener('resize', resize);

    const isJsdom =
      typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent);

    let gl: WebGL2RenderingContext | null = null;
    if (!isJsdom) {
      try {
        gl = canvas.getContext('webgl2', {
          antialias: false,
          powerPreference: 'low-power',
          failIfMajorPerformanceCaveat: true,
        });
      } catch {
        gl = null;
      }
    }

    if (gl) {
      const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
      const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
      const program = vs && fs ? gl.createProgram() : null;

      if (program && vs && fs) {
        gl.attachShader(program, vs);
        gl.attachShader(program, fs);
        gl.linkProgram(program);

        if (gl.getProgramParameter(program, gl.LINK_STATUS)) {
          const buffer = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
          gl.bufferData(
            gl.ARRAY_BUFFER,
            new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
            gl.STATIC_DRAW,
          );

          const posLoc = gl.getAttribLocation(program, 'a_pos');
          const timeLoc = gl.getUniformLocation(program, 'u_time');
          const resLoc = gl.getUniformLocation(program, 'u_res');
          const c1Loc = gl.getUniformLocation(program, 'u_c1');
          const c2Loc = gl.getUniformLocation(program, 'u_c2');
          const c3Loc = gl.getUniformLocation(program, 'u_c3');

          const start = performance.now();
          const curC1 = [...PALETTES[themeRef.current].c1];
          const curC2 = [...PALETTES[themeRef.current].c2];
          const curC3 = [...PALETTES[themeRef.current].c3];

          const renderGl = (now: number) => {
            if (disposed || !gl) return;
            const target = PALETTES[themeRef.current];
            for (let i = 0; i < 3; i++) {
              curC1[i] += (target.c1[i] - curC1[i]) * 0.04;
              curC2[i] += (target.c2[i] - curC2[i]) * 0.04;
              curC3[i] += (target.c3[i] - curC3[i]) * 0.04;
            }

            gl.viewport(0, 0, canvas.width, canvas.height);
            gl.useProgram(program);
            gl.enableVertexAttribArray(posLoc);
            gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
            gl.uniform1f(timeLoc, (now - start) * 0.001);
            gl.uniform2f(resLoc, canvas.width, canvas.height);
            gl.uniform3f(c1Loc, curC1[0], curC1[1], curC1[2]);
            gl.uniform3f(c2Loc, curC2[0], curC2[1], curC2[2]);
            gl.uniform3f(c3Loc, curC3[0], curC3[1], curC3[2]);
            gl.drawArrays(gl.TRIANGLES, 0, 6);

            rafId = window.requestAnimationFrame(renderGl);
          };

          rafId = window.requestAnimationFrame(renderGl);

          return () => {
            disposed = true;
            window.cancelAnimationFrame(rafId);
            window.removeEventListener('resize', resize);
            gl?.deleteBuffer(buffer);
            gl?.deleteProgram(program);
            gl?.deleteShader(vs);
            gl?.deleteShader(fs);
          };
        }
      }
    }

    // Automatic Canvas2D animated swirl fallback (zero console errors in headless Chrome / jsdom)
    let ctx: CanvasRenderingContext2D | null = null;
    if (!isJsdom) {
      try {
        ctx = canvas.getContext('2d');
      } catch {
        ctx = null;
      }
    }

    if (ctx) {
      const resize2d = () => {
        if (!canvas) return;
        canvas.width = Math.max(1, Math.floor(window.innerWidth * 0.5));
        canvas.height = Math.max(1, Math.floor(window.innerHeight * 0.5));
      };
      resize2d();
      window.removeEventListener('resize', resize);
      window.addEventListener('resize', resize2d);

      const start = performance.now();
      let lastFrame = -100;
      const render2d = (now: number) => {
        if (disposed || !ctx) return;
        if (now - lastFrame >= 45) {
          lastFrame = now;
          const t = (now - start) * 0.0005;
          const w = canvas.width;
          const h = canvas.height;
          const pal = PALETTES[themeRef.current];

          const cx = w * (0.5 + Math.cos(t * 0.9) * 0.12);
          const cy = h * (0.5 + Math.sin(t * 0.7) * 0.12);
          const grad = ctx.createRadialGradient(cx, cy, Math.min(w, h) * 0.06, w * 0.5, h * 0.5, Math.max(w, h) * 0.78);
          grad.addColorStop(0, pal.css3);
          grad.addColorStop(0.5, pal.css2);
          grad.addColorStop(1, pal.css1);

          ctx.fillStyle = grad;
          ctx.fillRect(0, 0, w, h);

          // Subtle animated velvet swirl rings
          ctx.save();
          ctx.translate(w * 0.5, h * 0.5);
          ctx.rotate(t * 0.25);
          ctx.strokeStyle = 'rgba(245, 184, 46, 0.05)';
          ctx.lineWidth = 1.5;
          for (let i = 1; i <= 4; i++) {
            ctx.beginPath();
            ctx.ellipse(0, 0, w * 0.16 * i, h * 0.12 * i, t * 0.2 * i, 0, Math.PI * 2);
            ctx.stroke();
          }
          ctx.restore();
        }

        rafId = window.requestAnimationFrame(render2d);
      };

      rafId = window.requestAnimationFrame(render2d);

      return () => {
        disposed = true;
        window.cancelAnimationFrame(rafId);
        window.removeEventListener('resize', resize2d);
      };
    }

    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      style={{
        position: 'fixed',
        inset: 0,
        width: '100%',
        height: '100%',
        zIndex: 'var(--z-bg)',
        pointerEvents: 'none',
      }}
    />
  );
}
