const canvas = document.getElementById('sky');
const gl = canvas.getContext('webgl', { antialias: false });

const FRAG = `
precision highp float;
uniform vec2 uRes;
uniform float uTime;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}

float fbm(vec2 p) {
  float sum = 0.0, amp = 0.5;
  for (int i = 0; i < 7; i++) {
    sum += amp * noise(p);
    p = mat2(1.6, 1.2, -1.2, 1.6) * p + 3.1;
    amp *= 0.5;
  }
  return sum;
}

// Soft folds of light: noise bent by noise bent by noise.
float folds(vec2 p, float t) {
  vec2 q = vec2(fbm(p + t * 0.05), fbm(p + vec2(5.2, 1.3) - t * 0.04));
  vec2 r = vec2(fbm(p + 3.0 * q + vec2(1.7, 9.2) + t * 0.08), fbm(p + 3.0 * q + vec2(8.3, 2.8)));
  return fbm(p + 2.5 * r);
}

float stars(vec2 uv, float t) {
  float lit = 0.0;
  for (int i = 0; i < 40; i++) {
    vec2 at = vec2(hash(vec2(float(i), 1.0)), hash(vec2(float(i), 2.0)));
    float d = length((uv - at) * vec2(uRes.x / uRes.y, 1.0));
    lit += exp(-d * d * 60000.0) * (0.6 + 0.4 * sin(t + float(i)));
  }
  return lit;
}

void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 p = (uv - 0.5) * vec2(uRes.x / uRes.y, 1.0) * 2.4;
  float glow = folds(p, uTime);
  // The light lives in a band across the upper part of the frame.
  float band = smoothstep(0.34, 0.62, uv.y) * (1.0 - smoothstep(0.8, 1.0, uv.y));
  vec3 night = mix(vec3(0.027, 0.043, 0.078), vec3(0.05, 0.075, 0.15), uv.y);
  vec3 warm = mix(vec3(0.75, 0.28, 0.12), vec3(1.0, 0.78, 0.42), glow);
  vec3 col = night + warm * pow(glow, 3.0) * band * 1.8;
  col += stars(uv, uTime) * vec3(0.9, 0.95, 1.0);
  gl_FragColor = vec4(col, 1.0);
}`;

function shader(type, source) {
  const s = gl.createShader(type);
  gl.shaderSource(s, source);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
  return s;
}

const program = gl.createProgram();
gl.attachShader(program, shader(gl.VERTEX_SHADER, 'attribute vec2 a; void main() { gl_Position = vec4(a, 0, 1); }'));
gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAG));
gl.linkProgram(program);
gl.useProgram(program);
gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
gl.enableVertexAttribArray(0);
gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

const uRes = gl.getUniformLocation(program, 'uRes'), uTime = gl.getUniformLocation(program, 'uTime');

function resize() {
  const ratio = window.devicePixelRatio || 1;
  canvas.width = innerWidth * ratio;
  canvas.height = innerHeight * ratio;
  gl.viewport(0, 0, canvas.width, canvas.height);
}
addEventListener('resize', resize);
resize();

function frame(now) {
  gl.uniform2f(uRes, canvas.width, canvas.height);
  gl.uniform1f(uTime, now / 1000);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
