const canvas = document.querySelector("#lotus");
const loading = document.querySelector("#loading");
const $ = (id) => document.getElementById(id);
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const themes = ["neon", "blood", "moon", "jade"];
const state = {
  flower: 0,
  time: 2.3,
  bloom: 0.86,
  speed: 1,
  glow: 0.65,
  palette: 0,
  paused: reducedMotion.matches,
  azimuth: 0.28,
  elevation: 0.43,
  distance: 8.5,
};
let saveRequested = false;
let stopRendering = () => {};

function failGraphics(error) {
  stopRendering();
  loading.hidden = false;
  loading.textContent = error.message.includes("WebGL 2")
    ? error.message
    : "The animation could not start. Please reload or try another browser.";
  $("runtime").textContent = "UNABLE TO RUN";
  document.querySelectorAll(".controls button, .controls input").forEach((control) => {
    control.disabled = true;
  });
  canvas.setAttribute("aria-disabled", "true");
  canvas.tabIndex = -1;
  canvas.style.pointerEvents = "none";
  canvas.blur();
  console.error(error);
}


function shaderProgram(gl, vertex, fragment) {
  const shaders = [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ].map(([type, source]) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
      throw new Error(gl.getShaderInfoLog(shader));
    return shader;
  });
  const program = gl.createProgram();
  for (const shader of shaders) gl.attachShader(program, shader);
  gl.linkProgram(program);
  for (const shader of shaders) gl.deleteShader(shader);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw new Error(gl.getProgramInfoLog(program));
  return {
    program,
    uniform: Object.fromEntries(
      Array.from(
        { length: gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) },
        (_, i) => {
          const name = gl.getActiveUniform(program, i).name;
          return [name, gl.getUniformLocation(program, name)];
        },
      ),
    ),
  };
}

const meshVertex = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPosition;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec4 aColor;
uniform mat4 uMatrix;
uniform float uReflection;
uniform ivec3 uGrid;
uniform vec2 uShift;
out vec3 normal;
out vec3 world;
out vec4 color;
out vec2 uv;
void main(){
  vec3 p=aPosition;
  p.y=mix(p.y,-p.y-1.28,uReflection);
  normal=aNormal*vec3(1.,mix(1.,-1.,uReflection),1.);
  world=p; color=aColor;
  int row=gl_VertexID/uGrid.y;
  uv=row<uGrid.x*uGrid.z
    ? vec2(row%uGrid.x,gl_VertexID%uGrid.y)/vec2(uGrid.xy-1)
    : vec2(0.,.45);
  gl_Position=uMatrix*vec4(p,1.);
  gl_Position.xy+=uShift*gl_Position.w;
}`;
const meshFragment = `#version 300 es
precision highp float;
in vec3 normal;
in vec3 world;
in vec4 color;
in vec2 uv;
uniform vec3 uEye;
uniform float uReflection;
uniform float uGlow;
out vec4 frag;
void main(){
  vec3 n=normalize(normal);
  if(!gl_FrontFacing)n=-n;
  vec3 view=normalize(uEye-world);
  float lambert=.40+.48*abs(dot(n,normalize(vec3(-.4,1.,.65))));
  float rim=pow(1.-abs(dot(n,view)),3.);
  float edge=smoothstep(.86,1.,abs(uv.y*2.-1.));
  float vein=pow(.5+.5*cos((uv.y-.5)*76.+uv.x*8.),24.);
  float silk=pow(max(0.,dot(reflect(-normalize(vec3(-.5,1.,1.)),n),view)),24.);
  vec3 lit=color.rgb*(lambert+vein*.11)+color.rgb*rim*(.32+uGlow*.75);
  lit+=color.rgb*edge*(.2+uGlow*.38)+vec3(.52,.62,.59)*silk*.25;
  float reflectionFade=clamp(1.-(-world.y-1.28)*.35,0.,1.);
  frag=vec4(lit,mix(1.,.16*reflectionFade,uReflection));
}`;
const pointVertex = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPosition;
layout(location=2) in vec4 aColor;
uniform mat4 uMatrix;
uniform vec2 uShift;
uniform float uPixelRatio;
out vec4 color;
void main(){
  gl_Position=uMatrix*vec4(aPosition,1.);
  gl_Position.xy+=uShift*gl_Position.w;
  gl_PointSize=clamp((22.+aColor.a*25.)/gl_Position.w,1.,7.)*uPixelRatio;
  color=aColor;
}`;
const pointFragment = `#version 300 es
precision highp float;
in vec4 color;
out vec4 frag;
void main(){
  float d=length(gl_PointCoord-.5)*2.;
  float alpha=pow(max(0.,1.-d),2.)*color.a;
  frag=vec4(color.rgb*1.4,alpha);
}`;
const fullscreenVertex = `#version 300 es
precision highp float;
out vec2 uv;
void main(){
  vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));
  uv=p; gl_Position=vec4(p*2.-1.,0.,1.);
}`;
const blurFragment = `#version 300 es
precision highp float;
in vec2 uv;
uniform sampler2D uImage;
uniform vec2 uDirection;
uniform float uThreshold;
out vec4 frag;
vec3 sampleLight(vec2 at){vec3 c=texture(uImage,at).rgb;return max(c-vec3(uThreshold),vec3(0.));}
void main(){
 vec3 c=sampleLight(uv)*.227027;
 c+=sampleLight(uv+uDirection*1.384615)*.316216;
 c+=sampleLight(uv-uDirection*1.384615)*.316216;
 c+=sampleLight(uv+uDirection*3.230769)*.070270;
 c+=sampleLight(uv-uDirection*3.230769)*.070270;
 frag=vec4(c,1.);
}`;
const composeFragment = `#version 300 es
precision highp float;
in vec2 uv;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform float uGlow;
out vec4 frag;
void main(){
 vec3 scene=texture(uScene,uv).rgb;
 vec3 bloom=texture(uBloom,uv).rgb;
 vec3 c=scene+bloom*uGlow*1.7;
 float vignette=1.-.28*pow(length((uv-.5)*1.1),2.);
 frag=vec4(c*vignette,1.);
}`;

function cameraMatrix(out, view, projection, eye, aspect) {
  const ce = Math.cos(state.elevation);
  eye[0] = Math.sin(state.azimuth) * ce * state.distance;
  eye[1] = Math.sin(state.elevation) * state.distance + 0.7;
  eye[2] = Math.cos(state.azimuth) * ce * state.distance;
  const zx = eye[0] / state.distance,
    zy = (eye[1] - 0.7) / state.distance,
    zz = eye[2] / state.distance;
  const inverse = 1 / Math.hypot(zx, zz);
  const xx = zz * inverse,
    xz = -zx * inverse;
  const yx = zy * xz,
    yy = zz * xx - zx * xz,
    yz = -zy * xx;
  view.set([
    xx,
    yx,
    zx,
    0,
    0,
    yy,
    zy,
    0,
    xz,
    yz,
    zz,
    0,
    -(xx * eye[0] + xz * eye[2]),
    -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
    -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
    1,
  ]);
  const f = 1 / Math.tan(Math.PI / 8);
  projection.fill(0);
  projection[0] = f / aspect;
  projection[5] = f;
  projection[10] = -1.004;
  projection[11] = -1;
  projection[14] = -0.2004;
  for (let col = 0; col < 4; col++)
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] =
        projection[row] * view[col * 4] +
        projection[4 + row] * view[col * 4 + 1] +
        projection[8 + row] * view[col * 4 + 2] +
        projection[12 + row] * view[col * 4 + 3];
    }
}

function controls(models, redraw) {
  function selectFlower(id) {
    state.flower = id;
    const { name, petals, note, elevation } = models[id];
    state.elevation = elevation;
    $("flower-note").textContent = note;
    $("study").textContent = `STUDY 00${id + 1}`;
    $("petal-count").textContent = petals;
    $("petal-label").textContent = id === 0 ? "sculpted petals" : "corolla lobes";
    canvas.setAttribute(
      "aria-label",
      `A three-dimensional ${name} with breathing petals and drifting pollen. Drag to orbit, or use arrow keys while focused.`,
    );
    $("save").setAttribute("aria-label", `Save a PNG of the ${name}`);
  }
  document.querySelectorAll("[name=flower]").forEach((input) => {
    if (input.checked) selectFlower(Number(input.value));
    input.addEventListener("change", () => selectFlower(Number(input.value)));
  });
  function updatePause() {
    $("pause").textContent = state.paused ? "Play" : "Pause";
    $("pause").setAttribute("aria-pressed", String(state.paused));
  }
  updatePause();
  document.querySelectorAll("[name=palette]").forEach((input) =>
    input.addEventListener("change", () => {
      state.palette = Number(input.value);
      document.body.dataset.theme = themes[state.palette];
    }),
  );
  for (const [name, format] of [
    ["bloom", (v) => `${v}%`],
    ["speed", (v) => `${(v / 100).toFixed(1)}×`],
    ["glow", (v) => `${v}%`],
  ]) {
    $(name).addEventListener("input", () => {
      const value = Number($(name).value);
      state[name] = value / 100;
      $(`${name}-value`).textContent = format(value);
    });
  }
  $("pause").addEventListener("click", () => {
    state.paused = !state.paused;
    updatePause();
  });
  reducedMotion.addEventListener("change", (event) => {
    if (event.matches) {
      state.paused = true;
      updatePause();
      redraw();
    }
  });
  $("reset").addEventListener("click", () => {
    Object.assign(state, {
      time: 2.3,
      bloom: 0.86,
      speed: 1,
      glow: 0.65,
      palette: 0,
      paused: reducedMotion.matches,
      azimuth: 0.28,
      elevation: 0.43,
      distance: 8.5,
    });
    document.querySelector('[name=flower][value="0"]').checked = true;
    selectFlower(0);
    document.querySelector('[name=palette][value="0"]').checked = true;
    document.body.dataset.theme = "neon";
    for (const [name, value] of [
      ["bloom", 86],
      ["speed", 100],
      ["glow", 65],
    ]) {
      $(name).value = value;
      $(name).dispatchEvent(new Event("input"));
    }
    updatePause();
  });
  $("save").addEventListener("click", () => {
    saveRequested = true;
  });
  let pointer = null;
  canvas.addEventListener("pointerdown", (e) => {
    pointer = { id: e.pointerId, x: e.clientX, y: e.clientY };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!pointer || pointer.id !== e.pointerId) return;
    const previousAzimuth = state.azimuth, previousElevation = state.elevation;
    state.azimuth -= (e.clientX - pointer.x) * 0.006;
    state.elevation = Math.max(
      0.1,
      Math.min(1.3, state.elevation + (e.clientY - pointer.y) * 0.004),
    );
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    if (state.azimuth !== previousAzimuth || state.elevation !== previousElevation)
      redraw();
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
    canvas.addEventListener(type, () => {
      pointer = null;
    });
  canvas.addEventListener("keydown", (e) => {
    if (e.key === " ") {
      e.preventDefault();
      $("pause").click();
    }
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key))
      return;
    e.preventDefault();
    const previousAzimuth = state.azimuth, previousElevation = state.elevation;
    state.azimuth +=
      e.key === "ArrowLeft" ? -0.12 : e.key === "ArrowRight" ? 0.12 : 0;
    state.elevation = Math.max(
      0.1,
      Math.min(
        1.3,
        state.elevation +
          (e.key === "ArrowUp" ? 0.08 : e.key === "ArrowDown" ? -0.08 : 0),
      ),
    );
    if (state.azimuth !== previousAzimuth || state.elevation !== previousElevation)
      redraw();
  });
  // Leave wheel scrolling to the document. The focused canvas supports +/- zoom.
  canvas.addEventListener("keydown", (e) => {
    if (e.key === "+" || e.key === "-") {
      e.preventDefault();
      const previousDistance = state.distance;
      state.distance = Math.max(
        5.5,
        Math.min(12, state.distance + (e.key === "+" ? -0.3 : 0.3)),
      );
      if (state.distance !== previousDistance) redraw();
    }
  });
  for (const type of ["input", "change", "click"])
    $("graphics-controls").addEventListener(type, redraw);
}

function sourceViewer() {
  const dialog = $("source-dialog");
  let selection = 0;
  dialog.addEventListener("close", () => {
    if (!dialog.open) selection++;
  });
  async function openSource(tests) {
    const current = ++selection;
    $("source-title").textContent = tests ? "The invariants." : "Inside the bloom.";
    $("source-code").textContent = "Loading source…";
    if (!dialog.open) dialog.showModal();
    try {
      const response = await fetch(document.body.dataset.sourceUrl);
      if (!response.ok)
        throw new Error(`Source request failed (${response.status})`);
      const text = await response.text();
      if (current !== selection) return;
      $("source-code").textContent = tests
        ? text.slice(text.indexOf('test "breathing'))
        : text;
    } catch (error) {
      if (current === selection)
        $("source-code").textContent = "The source is unavailable. Please try again later.";
    }
  }
  $("source-open").addEventListener("click", () => openSource(false));
  $("tests-open").addEventListener("click", () => openSource(true));
  $("source-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) {
      const r = dialog.getBoundingClientRect();
      if (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      )
        dialog.close();
    }
  });
}


// Each Blood surface is a grid. Build connectivity once, not on every switch.
function buildModel(gl, e, id, name, note, elevation) {
  const rows = e.lotus_rows(), cols = e.lotus_columns(id);
  const surface = e.lotus_surface_count(id);
  const size = rows * cols;
  const indices = new Uint16Array((surface / size) * (rows - 1) * (cols - 1) * 6);
  let at = 0;
  for (let base = 0; base < surface; base += size)
    for (let row = 0; row < rows - 1; row++)
      for (let col = 0; col < cols - 1; col++) {
        const a = base + row * cols + col, b = a + cols;
        indices[at++] = a;
        indices[at++] = b;
        indices[at++] = a + 1;
        indices[at++] = a + 1;
        indices[at++] = b;
        indices[at++] = b + 1;
      }
  const indexBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  return {
    name, note, elevation, rows, cols, surface, indexBuffer,
    indexCount: indices.length,
    count: e.lotus_vertex_count(id),
    petals: e.lotus_petal_count(id),
  };
}

async function start() {
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: true,
    powerPreference: "high-performance",
  });
  if (!gl)
    throw new Error(
      "This sculpture needs WebGL 2. Enable graphics acceleration and reload.",
    );
  const response = await fetch(document.body.dataset.wasmUrl);
  if (!response.ok)
    throw new Error(
      "The animation is unavailable. Please try again later.",
    );
  const bytes = await response.arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const e = instance.exports;
  e.__wasm_call_ctors?.();
  const models = [
    buildModel(gl, e, 0, "lotus", "Forty-eight petals. A thousand possibilities.", 0.43),
    buildModel(gl, e, 1, "lisianthus", "Five folded lobes unfurl into a cup.", 0.88),
  ];
  const stride = e.lotus_stride();
  const floatCount = Math.max(...models.map((model) => model.count)) * stride,
    byteCount = floatCount * 4;
  const ptr = e.blood_alloc(byteCount, 16) >>> 0;
  if (!ptr) throw new Error("Blood could not allocate the vertex buffer.");
  let vertices = new Float32Array(e.memory.buffer, ptr, floatCount);
  $("wasm-size").textContent = `${(bytes.byteLength / 1024).toFixed(1)} KB`;
  const mesh = shaderProgram(gl, meshVertex, meshFragment),
    points = shaderProgram(gl, pointVertex, pointFragment);
  const blur = shaderProgram(gl, fullscreenVertex, blurFragment),
    compose = shaderProgram(gl, fullscreenVertex, composeFragment);
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, byteCount, gl.DYNAMIC_DRAW);
  for (const [location, size, offset] of [
    [0, 3, 0],
    [1, 3, 12],
    [2, 4, 24],
  ]) {
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride * 4, offset);
  }
  const fullscreenVao = gl.createVertexArray();
  function target(depth) {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    for (const property of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
      gl.texParameteri(gl.TEXTURE_2D, property, gl.LINEAR);
    for (const property of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
      gl.texParameteri(gl.TEXTURE_2D, property, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      texture,
      0,
    );
    return {
      texture,
      fbo,
      depth: depth ? gl.createRenderbuffer() : null,
      width: 0,
      height: 0,
    };
  }
  const scene = target(true),
    bloomA = target(false),
    bloomB = target(false);
  function sizeTarget(t, w, h) {
    t.width = w;
    t.height = h;
    gl.bindTexture(gl.TEXTURE_2D, t.texture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA8,
      w,
      h,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    if (t.depth) {
      gl.bindRenderbuffer(gl.RENDERBUFFER, t.depth);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h);
      gl.framebufferRenderbuffer(
        gl.FRAMEBUFFER,
        gl.DEPTH_ATTACHMENT,
        gl.RENDERBUFFER,
        t.depth,
      );
    }
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
      throw new Error("Unable to create the WebGL render target.");
  }
  let dirty = true,
    pixelRatio = 1;
  const resizeObserver = new ResizeObserver(() => {
    dirty = true;
    redraw();
  });
  resizeObserver.observe(canvas);
  const matrix = new Float32Array(16),
    view = new Float32Array(16),
    projection = new Float32Array(16),
    eye = new Float32Array(3);
  const shift = new Float32Array(2);
  let last = performance.now(),
    sampleTime = last,
    work = 0,
    samples = 0,
    request = 0,
    disposed = false;
  let geometryTime = NaN,
    geometryBloom = NaN,
    geometryPalette = -1,
    geometryFlower = -1;
  stopRendering = () => {
    disposed = true;
    cancelAnimationFrame(request);
    resizeObserver.disconnect();
  };
  function texture(unit, t) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
  }
  function redraw() {
    if (!request && !disposed && !document.hidden) {
      last = performance.now();
      request = requestAnimationFrame(draw);
    }
  }
  function draw(now) {
    request = 0;
    try {
      const elapsed = Math.min((now - last) / 1000, 0.05);
      last = now;
      if (!state.paused) state.time += elapsed * state.speed;
      if (dirty) {
        dirty = false;
        pixelRatio = Math.min(devicePixelRatio || 1, 2);
        canvas.width = Math.max(1, Math.round(canvas.clientWidth * pixelRatio));
        canvas.height = Math.max(
          1,
          Math.round(canvas.clientHeight * pixelRatio),
        );
        sizeTarget(scene, canvas.width, canvas.height);
        sizeTarget(
          bloomA,
          Math.max(1, canvas.width >> 1),
          Math.max(1, canvas.height >> 1),
        );
        sizeTarget(bloomB, bloomA.width, bloomA.height);
        shift[0] = innerWidth > 700 ? 0.04 : 0;
        shift[1] = innerWidth > 700 ? -0.08 : 0;
      }
      gl.bindVertexArray(vao);
      const model = models[state.flower];
      const { count, surface, indexCount } = model;
      if (state.flower !== geometryFlower)
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, model.indexBuffer);
      if (
        state.flower !== geometryFlower ||
        state.time !== geometryTime ||
        state.bloom !== geometryBloom ||
        state.palette !== geometryPalette
      ) {
        const begin = performance.now();
        if (
          e.lotus_frame(
            state.time,
            state.bloom,
            state.palette,
            state.flower,
            ptr,
            floatCount,
          ) !== count
        )
          throw new Error("Blood rejected the vertex buffer.");
        work += performance.now() - begin;
        samples++;
        if (vertices.buffer !== e.memory.buffer)
          vertices = new Float32Array(e.memory.buffer, ptr, floatCount);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, vertices, 0, count * stride);
        geometryFlower = state.flower;
        geometryTime = state.time;
        geometryBloom = state.bloom;
        geometryPalette = state.palette;
      }
      cameraMatrix(matrix, view, projection, eye, canvas.width / canvas.height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fbo);
      gl.viewport(0, 0, scene.width, scene.height);
      gl.clearColor(0.014, 0.018, 0.024, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(mesh.program);
      gl.uniform3i(mesh.uniform.uGrid, model.rows, model.cols, model.petals);
      gl.uniformMatrix4fv(mesh.uniform.uMatrix, false, matrix);
      gl.uniform3fv(mesh.uniform.uEye, eye);
      gl.uniform2fv(mesh.uniform.uShift, shift);
      gl.uniform1f(mesh.uniform.uGlow, state.glow);
      gl.uniform1f(mesh.uniform.uReflection, 1);
      gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_SHORT, 0);
      gl.uniform1f(mesh.uniform.uReflection, 0);
      gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_SHORT, 0);
      gl.useProgram(points.program);
      gl.uniformMatrix4fv(points.uniform.uMatrix, false, matrix);
      gl.uniform2fv(points.uniform.uShift, shift);
      gl.uniform1f(points.uniform.uPixelRatio, pixelRatio);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      gl.depthMask(false);
      gl.drawArrays(gl.POINTS, surface, count - surface);
      gl.depthMask(true);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.bindVertexArray(fullscreenVao);
      gl.useProgram(blur.program);
      gl.uniform1i(blur.uniform.uImage, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, bloomA.fbo);
      gl.viewport(0, 0, bloomA.width, bloomA.height);
      texture(0, scene.texture);
      gl.uniform2f(blur.uniform.uDirection, 2.5 / scene.width, 0);
      gl.uniform1f(blur.uniform.uThreshold, 0.3);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindFramebuffer(gl.FRAMEBUFFER, bloomB.fbo);
      texture(0, bloomA.texture);
      gl.uniform2f(blur.uniform.uDirection, 0, 2.5 / bloomA.height);
      gl.uniform1f(blur.uniform.uThreshold, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.useProgram(compose.program);
      texture(0, scene.texture);
      texture(1, bloomB.texture);
      gl.uniform1i(compose.uniform.uScene, 0);
      gl.uniform1i(compose.uniform.uBloom, 1);
      gl.uniform1f(compose.uniform.uGlow, state.glow);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (saveRequested) {
        saveRequested = false;
        const filename = `${model.name}-${themes[state.palette]}.png`;
        canvas.toBlob((blob) => {
          if (!blob) return;
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = filename;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        });
      }
      if (now - sampleTime > 750 && samples) {
        $("frame-time").textContent = `${(work / samples).toFixed(2)} ms`;
        sampleTime = now;
        work = 0;
        samples = 0;
      }
      if (!disposed && !document.hidden && !state.paused && state.speed > 0)
        request = requestAnimationFrame(draw);
    } catch (error) {
      failGraphics(error);
    }
  }
  canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    failGraphics(new Error("Graphics context lost. Reload to regrow the flower."));
  });
  document.addEventListener("visibilitychange", () => {
    cancelAnimationFrame(request);
    request = 0;
    redraw();
  });
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) {
      disposed = true;
      cancelAnimationFrame(request);
      resizeObserver.disconnect();
      e.blood_free(ptr, byteCount);
    }
  });
  state.paused = reducedMotion.matches;
  controls(models, redraw);
  $("graphics-controls").disabled = false;
  canvas.removeAttribute("aria-disabled");
  canvas.tabIndex = 0;
  loading.hidden = true;
  $("runtime").textContent = "BLOOD / WASM LIVE";
  redraw();
}
sourceViewer();
start().catch(failGraphics);
