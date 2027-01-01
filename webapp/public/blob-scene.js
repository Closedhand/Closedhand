// public/blob-scene.js - the smoke ring behind closedhand.com's home page and
// the web chat: the starfield, the oil-slick blob and the asteroid and
// satellite easter egg. One script, served by both (closedhand-com/public and
// webapp/public hold the same file; scripts/check-vendored-identical.js checks).
// Needs three.js loaded first, a <canvas id="blobCanvas"> and window.heroLive.
(function() {
  var isMobileDevice = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
  var canvas = document.getElementById('blobCanvas');
  var renderer;

  // === OIL-SLICK BLOB ===
  var vertexShader = [
    'uniform float uTime;',
    'varying vec3 vNormal;',
    'varying vec3 vPosition;',
    'varying float vDisplacement;',
    '',
    'vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }',
    'vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }',
    'vec4 permute(vec4 x) { return mod289(((x*34.0)+1.0)*x); }',
    'vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }',
    '',
    'float snoise(vec3 v) {',
    '  const vec2 C = vec2(1.0/6.0, 1.0/3.0);',
    '  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);',
    '  vec3 i = floor(v + dot(v, C.yyy));',
    '  vec3 x0 = v - i + dot(i, C.xxx);',
    '  vec3 g = step(x0.yzx, x0.xyz);',
    '  vec3 l = 1.0 - g;',
    '  vec3 i1 = min(g.xyz, l.zxy);',
    '  vec3 i2 = max(g.xyz, l.zxy);',
    '  vec3 x1 = x0 - i1 + C.xxx;',
    '  vec3 x2 = x0 - i2 + C.yyy;',
    '  vec3 x3 = x0 - D.yyy;',
    '  i = mod289(i);',
    '  vec4 p = permute(permute(permute(',
    '    i.z + vec4(0.0, i1.z, i2.z, 1.0))',
    '    + i.y + vec4(0.0, i1.y, i2.y, 1.0))',
    '    + i.x + vec4(0.0, i1.x, i2.x, 1.0));',
    '  float n_ = 0.142857142857;',
    '  vec3 ns = n_ * D.wyz - D.xzx;',
    '  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);',
    '  vec4 x_ = floor(j * ns.z);',
    '  vec4 y_ = floor(j - 7.0 * x_);',
    '  vec4 x = x_ * ns.x + ns.yyyy;',
    '  vec4 y = y_ * ns.x + ns.yyyy;',
    '  vec4 h = 1.0 - abs(x) - abs(y);',
    '  vec4 b0 = vec4(x.xy, y.xy);',
    '  vec4 b1 = vec4(x.zw, y.zw);',
    '  vec4 s0 = floor(b0)*2.0 + 1.0;',
    '  vec4 s1 = floor(b1)*2.0 + 1.0;',
    '  vec4 sh = -step(h, vec4(0.0));',
    '  vec4 a0 = b0.xzyw + s0.xzyw*sh.xxyy;',
    '  vec4 a1 = b1.xzyw + s1.xzyw*sh.zzww;',
    '  vec3 p0 = vec3(a0.xy, h.x);',
    '  vec3 p1 = vec3(a0.zw, h.y);',
    '  vec3 p2 = vec3(a1.xy, h.z);',
    '  vec3 p3 = vec3(a1.zw, h.w);',
    '  vec4 norm = taylorInvSqrt(vec4(dot(p0,p0), dot(p1,p1), dot(p2,p2), dot(p3,p3)));',
    '  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;',
    '  vec4 m = max(0.6 - vec4(dot(x0,x0), dot(x1,x1), dot(x2,x2), dot(x3,x3)), 0.0);',
    '  m = m * m;',
    '  return 42.0 * dot(m*m, vec4(dot(p0,x0), dot(p1,x1), dot(p2,x2), dot(p3,x3)));',
    '}',
    '',
    'void main() {',
    '  float t = uTime * 0.1;',
    '  float n1 = snoise(position * 0.8 + t) * 0.6;',
    '  float n2 = snoise(position * 1.5 - t * 0.5) * 0.25;',
    '  float displacement = n1 + n2;',
    '  vDisplacement = displacement;',
    '  vec3 newPos = position + normal * displacement * 0.4;',
    '  vPosition = (modelViewMatrix * vec4(newPos, 1.0)).xyz;',
    '',
    '  float eps = 0.05;',
    '  vec3 tang = normalize(cross(normal, vec3(0.0,1.0,0.001)));',
    '  vec3 bitan = cross(normal, tang);',
    '  float dn1 = snoise((position+tang*eps)*0.8+t)*0.6 + snoise((position+tang*eps)*1.5-t*0.5)*0.25;',
    '  float dn2 = snoise((position+bitan*eps)*0.8+t)*0.6 + snoise((position+bitan*eps)*1.5-t*0.5)*0.25;',
    '  vec3 p1 = (position+tang*eps) + normal*dn1*0.4;',
    '  vec3 p2 = (position+bitan*eps) + normal*dn2*0.4;',
    '  vNormal = normalize(normalMatrix * normalize(cross(p1 - newPos, p2 - newPos)));',
    '',
    '  gl_Position = projectionMatrix * modelViewMatrix * vec4(newPos, 1.0);',
    '}'
  ].join('\n');

  var fragmentShader = [
    'uniform float uTime;',
    'uniform float uPulse;',
    'uniform float uLift;',
    'uniform float uLight;',
    'varying vec3 vNormal;',
    'varying vec3 vPosition;',
    'varying float vDisplacement;',
    '',
    'vec3 iridescence(float angle, float disp) {',
    '  float film = 0.5 + disp * 0.2 + angle * 0.3;',
    '  float phase = film * 14.0 + uTime * 0.08;',
    '  // The film cycles through the warm end of the palette, the same',
    '  // ember the still phone ground uses: madder, ochre, a deep plum',
    '  // and cream soft, blended by phase. Never white.',
    '  vec3 madder = vec3(0.816, 0.337, 0.247);',
    '  vec3 plum = vec3(0.42, 0.22, 0.30);',
    '  vec3 ochre = vec3(0.816, 0.651, 0.322);',
    '  vec3 soft = vec3(0.714, 0.60, 0.50);',
    '  float w0 = sin(phase) * 0.5 + 0.5;',
    '  float w1 = sin(phase + 1.57) * 0.5 + 0.5;',
    '  float w2 = sin(phase + 3.14) * 0.5 + 0.5;',
    '  float w3 = sin(phase + 4.71) * 0.5 + 0.5;',
    '  return (madder * w0 + ochre * w1 + plum * w2 + soft * w3) / (w0 + w1 + w2 + w3);',
    '}',
    '',
    'void main() {',
    '  vec3 viewDir = normalize(-vPosition);',
    '  vec3 n = normalize(vNormal);',
    '  float fresnel = 1.0 - abs(dot(viewDir, n));',
    '',
    '  // Smoke: very transparent, wispy edges only',
    '  float edgeFresnel = pow(fresnel, 3.0);',
    '  vec3 iridCol = iridescence(fresnel, vDisplacement);',
    '',
    '  // On cream the same ember film is laid on, darker, instead of added as light.',
    '  if (uLight > 0.5) {',
    '    // A pulse (a tap on Copy, a message sent) makes the wisps bold and',
    '    // deep ember for a moment, as the light flash does on dark.',
    '    // While the box is in use (uLift) the wisps stand out deeper and',
    '    // stronger, held steady; only the wisps, never the cream between.',
    '    float la = pow(fresnel, 4.0) * (0.16 + uLift * 0.2 + uPulse * 0.55) + uPulse * 0.02;',
    '    vec3 soft = mix(mix(iridCol, vec3(0.80, 0.40, 0.28), 0.35), vec3(0.94, 0.80, 0.70), 0.3);',
    '    gl_FragColor = vec4(mix(soft, vec3(0.72, 0.33, 0.22), clamp(uPulse * 0.6 + uLift * 0.35, 0.0, 1.0)), clamp(la, 0.0, 0.7));',
    '    return;',
    '  }',
    '  vec3 base = vec3(0.012, 0.011, 0.011);',
    '',
    '  // Subtle iridescent colour on the wispy edges',
    '  vec3 color = base + iridCol * edgeFresnel * 0.3;',
    '',
    '  // Faint rim light, ember rather than white',
    '  color += vec3(0.78, 0.42, 0.30) * pow(fresnel, 4.5) * 0.09;',
    '',
    '  // Specular',
    '  vec3 lightDir = normalize(vec3(0.3, 1.0, 0.6));',
    '  vec3 halfDir = normalize(lightDir + viewDir);',
    '  float spec = pow(max(dot(n, halfDir), 0.0), 60.0);',
    '  color += vec3(0.9, 0.66, 0.50) * spec * 0.06;',
    '',
    '  // While the box is in use the wisps glow warmer, held steady',
    '  color += color * uLift * 1.4;',
    '',
    '  // Pulse flash: briefly brightens everything',
    '  color += color * uPulse * 3.0;',
    '  color += vec3(0.5, 0.25, 0.18) * uPulse * 0.12;',
    '',
    '  // Gaseous alpha: very faint, edges only',
    '  float alpha = edgeFresnel * 0.35 + pow(fresnel, 1.5) * 0.08;',
    '  alpha += uPulse * 0.12 + edgeFresnel * uLift * 0.25;',
    '  alpha = clamp(alpha, 0.0, 0.6);',
    '',
    '  gl_FragColor = vec4(color, alpha);',
    '}'
  ].join('\n');

  // Phones get the still version of the ground: the full-screen smoke costs
  // battery and a shader compile on a small screen. On closedhand.com tablets
  // do too (html.handheld, handheld.js), whose hero is the fist and its own
  // light smoke ring instead.
  var handheld = document.documentElement.classList.contains('handheld') ||
    (isMobileDevice && window.matchMedia('(max-width: 600px)').matches);
  // The theme in use (theme.js), picked or the device's.
  var isLight = function () { return document.documentElement.getAttribute('data-theme') === 'light'; };
  var still = null;
  function stillGround(on) {
    if (on && !still) {
      still = document.createElement('div');
      still.className = 'no-webgl-bg';
      document.body.insertBefore(still, document.body.firstChild);
    } else if (!on && still) {
      still.remove();
      still = null;
    }
  }
  try {
    if (handheld) throw new Error('phone: still background');
    renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: !isMobileDevice, alpha: true });
  } catch(e) {
    if (!/^phone:/.test(e.message)) console.warn('WebGL not available:', e.message);
    if (canvas) canvas.style.display = 'none';
    window.heroLive();
    stillGround(true);
    return;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, isMobileDevice ? 1.5 : 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setClearColor(0x100E0D, 1);

  var scene = new THREE.Scene();
  var camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 0.1, 200);
  camera.position.z = 5;

  // === STARFIELD (behind everything) ===
  var starCount = isMobileDevice ? 800 : 2000;
  var starGeo = new THREE.BufferGeometry();
  var starPos = new Float32Array(starCount * 3);
  var starSz = new Float32Array(starCount);
  for (var i = 0; i < starCount; i++) {
    starPos[i*3]   = (Math.random() - 0.5) * 140;
    starPos[i*3+1] = (Math.random() - 0.5) * 100;
    starPos[i*3+2] = -Math.random() * 70 - 1;
    starSz[i] = 0.4 + Math.random() * 2.0;
  }
  starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
  starGeo.setAttribute('size', new THREE.BufferAttribute(starSz, 1));

  var starMat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 } },
    vertexShader: [
      'attribute float size;',
      'uniform float uTime;',
      'varying float vAlpha;',
      'void main() {',
      '  vAlpha = 0.4 + 0.6 * sin(uTime * 0.6 + position.x * 0.3 + position.y * 0.2);',
      '  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);',
      '  gl_PointSize = size * (50.0 / -mvPos.z);',
      '  gl_Position = projectionMatrix * mvPos;',
      '}'
    ].join('\n'),
    fragmentShader: [
      'varying float vAlpha;',
      'void main() {',
      '  float d = length(gl_PointCoord - 0.5) * 2.0;',
      '  float a = smoothstep(1.0, 0.2, d) * vAlpha;',
      '  gl_FragColor = vec4(0.94, 0.9, 0.84, a);',
      '}'
    ].join('\n'),
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  var stars = new THREE.Points(starGeo, starMat);
  scene.add(stars);

  var geometry = new THREE.IcosahedronGeometry(2.1, isMobileDevice ? 48 : 128);
  var material = new THREE.ShaderMaterial({
    vertexShader: vertexShader,
    fragmentShader: fragmentShader,
    uniforms: { uTime: { value: 0 }, uPulse: { value: 0 }, uLift: { value: 0 }, uLight: { value: 0 } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });

  var mesh = new THREE.Mesh(geometry, material);
  mesh.position.y = -0.15;
  scene.add(mesh);

  // Blob scale target (grows in chat mode)
  var blobScale = 1;
  var blobScaleTarget = 1;
  window._setBlobScale = function(s) { blobScaleTarget = s; };

  var mouseX = 0, mouseY = 0;
  var pulseValue = 0;
  document.addEventListener('mousemove', function(e) {
    mouseX = (e.clientX / window.innerWidth - 0.5) * 2;
    mouseY = (e.clientY / window.innerHeight - 0.5) * 2;
  });
  document.addEventListener('touchmove', function(e) {
    var t = e.touches[0];
    mouseX = (t.clientX / window.innerWidth - 0.5) * 2;
    mouseY = (t.clientY / window.innerHeight - 0.5) * 2;
  }, { passive: true });

  // Pulse on focus (one-shot, then decay). Pressing into the question box
  // wakes the ring once, a softer pulse, and it then holds a steady lift
  // while the box is in use (html[data-ask-focus]), more while a question is
  // on its way (html[data-ask]), easing back after.
  var liftValue = 0;
  var reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  document.addEventListener('focusin', function(e) {
    if (e.target && e.target.id === 'chatInput') pulseValue = 1;
    if (e.target && e.target.id === 'askInput' && !reducedMotion.matches) pulseValue = Math.max(pulseValue, 0.5);
  });
  // Getting Closedhand (Download, or Copy for Docker) makes the ring glow
  // brighter, easing up over about a second and straight back down: a swell,
  // never a sudden flash. It held a lift for as long as the download might
  // take (up to three minutes), which read as the ring stuck bright.
  var swellUntil = 0;
  function liftTarget() {
    var root = document.documentElement, asking = root.getAttribute('data-ask');
    var held = asking === 'sending' ? 1 : asking === 'answering' ? 0.75 : root.hasAttribute('data-ask-focus') ? 0.55 : 0;
    return performance.now() < swellUntil ? Math.max(held, 0.95) : held;
  }
  document.addEventListener('click', function(e) {
    if (e.target && e.target.closest('[data-copy-install], #macAppLink, #windowsAppLink') && !reducedMotion.matches) swellUntil = performance.now() + 1600;
  });
  // The same swell when the page points the way there (public/ask.js).
  document.addEventListener('closedhand-calls', function() {
    if (!reducedMotion.matches) swellUntil = performance.now() + 1600;
  });

  // === EASTER EGGS: asteroid + satellite drifting across ===
  var drifters = [];
  var templates = {};

  function spawnDrifter(type) {
    var tmpl = templates[type];
    if (!tmpl) return;
    // Only 1 of each type on screen at once
    if (drifters.some(function(d) { return d.userData.type === type; })) return;

    var m = tmpl.clone();
    var size = type === 'satellite' ? (0.005 + Math.random() * 0.025) : (0.005 + Math.random() * 0.008);
    var brightness = 0.06 + (size - 0.005) / 0.025 * 0.18;
    m.traverse(function(c) {
      if (c.isMesh) {
        c.material = new THREE.MeshBasicMaterial({
          color: new THREE.Color(brightness * 1.05, brightness, brightness * 0.9),
        });
      }
    });
    m.scale.set(size, size, size);
    var fromLeft = Math.random() > 0.5;
    var startX = fromLeft ? -14 : 14;
    var endX = fromLeft ? 14 : -14;
    var y = (Math.random() - 0.5) * 7;
    var z = -5 - Math.random() * 15;
    m.position.set(startX, y, z);
    m.userData = {
      type: type,
      vx: (endX - startX) * (0.00008 + Math.random() * 0.00012),
      tumbleX: (Math.random() - 0.5) * 0.002,
      tumbleY: (Math.random() - 0.5) * 0.003,
      tumbleZ: (Math.random() - 0.5) * 0.001,
      fromLeft: fromLeft,
    };
    m.visible = !isLight();
    scene.add(m);
    drifters.push(m);
  }

  var gltfScript = document.createElement('script');
  gltfScript.src = '/vendor/GLTFLoader.js';
  gltfScript.onload = function() {
    var loader = new THREE.GLTFLoader();
    loader.load('/models/Asteroid.glb', function(gltf) {
      templates.asteroid = gltf.scene;
      setTimeout(function() { spawnDrifter('asteroid'); }, 15000 + Math.random() * 30000);
    });
    loader.load('/models/Satellite.glb', function(gltf) {
      templates.satellite = gltf.scene;
      setTimeout(function() { spawnDrifter('satellite'); }, 40000 + Math.random() * 60000);
    });
  };
  document.head.appendChild(gltfScript);

  // Dark: stars, drifters and smoke added as light to the night. Light: the
  // page's cream, the smoke laid on as ember, no night sky. Follows the
  // theme in use (theme.js), also when it changes with the page open.
  function applyScheme() {
    var light = isLight();
    renderer.setClearColor(new THREE.Color(getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || 0x100E0D), 1);
    material.uniforms.uLight.value = light ? 1 : 0;
    material.blending = light ? THREE.NormalBlending : THREE.AdditiveBlending;
    material.needsUpdate = true;
    stars.visible = !light;
    drifters.forEach(function (d) { d.visible = !light; });
  }
  applyScheme();
  // While theme.js draws a switch by hand (Safari before 18), the ground keeps
  // the old look outside the spreading ring and changes once it is done.
  document.documentElement.addEventListener('themechange', function () {
    if (document.documentElement.classList.contains('theme-spreading')) return;
    requestAnimationFrame(applyScheme);
  });

  // The glow eases by time, not by frames: frames dropped as a download
  // starts left the first press dimmer and slower than the next one, which
  // began where the first had got to (2026-12-07). ease(t) closes about 95%
  // of the gap in three times t seconds.
  var lastFrame = performance.now();
  function animate() {
    requestAnimationFrame(animate);
    var now = performance.now(), dt = Math.min(0.1, (now - lastFrame) / 1000);
    lastFrame = now;
    var ease = function (t) { return 1 - Math.exp(-dt / t); };
    starMat.uniforms.uTime.value += 0.008;
    material.uniforms.uTime.value += 0.0012;

    // Pulse decays quickly back to 0; getting Closedhand swells it instead,
    // rising in about half a second and holding as long as the swell lasts.
    var swelling = now < swellUntil;
    if (swelling) pulseValue += (0.4 - pulseValue) * ease(0.18);
    else pulseValue *= 1 - ease(0.4);
    if (pulseValue < 0.001) pulseValue = 0;
    material.uniforms.uPulse.value = pulseValue;

    // The lift eases to where the box is (about a second either way), and
    // up to a swell in about half a second.
    var lift = liftTarget();
    liftValue += (lift - liftValue) * (reducedMotion.matches ? 1 : ease(swelling && lift > liftValue ? 0.16 : 0.4));
    if (Math.abs(lift - liftValue) < 0.001) liftValue = lift;
    material.uniforms.uLift.value = liftValue;

    // Smooth blob scale transition
    blobScale += (blobScaleTarget - blobScale) * 0.015;
    mesh.scale.set(blobScale, blobScale, blobScale);

    mesh.rotation.x += (mouseY * 0.1 - mesh.rotation.x) * 0.01;
    mesh.rotation.y += (mouseX * 0.1 - mesh.rotation.y) * 0.01;
    mesh.rotation.z += 0.0003;

    // Animate drifters: straight line drift + tumble
    for (var ai = drifters.length - 1; ai >= 0; ai--) {
      var a = drifters[ai];
      a.position.x += a.userData.vx;
      a.rotation.x += a.userData.tumbleX;
      a.rotation.y += a.userData.tumbleY;
      a.rotation.z += a.userData.tumbleZ;
      var gone = a.userData.fromLeft ? a.position.x > 15 : a.position.x < -15;
      if (gone) {
        scene.remove(a);
        var type = a.userData.type;
        drifters.splice(ai, 1);
        // Schedule next spawn of same type (long delay)
        setTimeout(function() { spawnDrifter(type); }, 120000 + Math.random() * 180000);
      }
    }

    renderer.render(scene, camera);
  }
  animate();
  // The first frame above compiles the shaders and can hold the thread for a
  // while; the frame after it is the first one on screen, so the heading's
  // motion starts from there.
  requestAnimationFrame(function() { requestAnimationFrame(window.heroLive); });

  window.addEventListener('resize', function() {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });
})();
