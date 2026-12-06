const CROPS = [
  { name: "星光小青菜", type: "greens" },
  { name: "金色向日葵", type: "sunflower" },
  { name: "红果番茄", type: "tomato" }
];

let video;
let handpose;
let predictions = [];
let cameraReady = false;
let modelReady = false;
let modelLoading = false;
let started = false;

let cropIndex = 0;
let seeds = [];
let particles = [];
let growth = 0;
let bloom = 0;
let pollinated = false;
let flowerColor;

let lastSeedTime = 0;
let lastGesture = "none";
let gestureStartTime = 0;
let pinchArmed = true;

// 手势稳定器：避免模型单帧抖动造成误触
let gestureCandidate = "none";
let gestureCandidateFrames = 0;
let stableGesture = "none";
let smoothedPalm = null;
let lastHandSeenAt = 0;

let handScreenX = null;
let handScreenY = null;
let previousHandX = null;
let sunflowerAngle = 0;

let windTime = 0;
let harvestReady = false;

// 植物阶段切换
let stageTransitionActive = false;
let stageTransitionUntil = 0;

// 音效
let audioContext = null;
let masterGain = null;
let ambientStarted = false;

// 麦克风拍手检测
let micStream = null;
let micAnalyser = null;
let micBuffer = null;
let micReady = false;
let lastClapTime = 0;

// 番茄授粉蝴蝶
let butterflyActive = false;
let butterflyX = 0;
let butterflyY = 0;
let butterflyLife = 0;

const MAX_SEEDS = 22;
const SEED_INTERVAL = 260;
const STAGE_GAP_MS = 2200;

function setup() {
  const canvas = createCanvas(windowWidth, windowHeight);
  canvas.parent("stage");
  pixelDensity(1); // 高分屏限制为 1，显著降低全屏绘制成本
  frameRate(30);

  flowerColor = color("#ff876f");

  document.querySelector("#petalColor").addEventListener("input", event => {
    flowerColor = color(event.target.value);
  });

  document.querySelector("#startButton").addEventListener("click", beginGarden);
  setupCameraDrag();
}

function draw() {
  windTime += 0.012;
  drawDreamyLandscape();

  if (started) {
    const hand = getHandData();

    updateGesture(hand);
    updateInteractions(hand);

    drawPlants();
    drawButterfly();
    drawStageTransition();
    updateAndDrawParticles();
    drawHandTrail();
    updateHud(hand);
  } else {
    drawAmbientSparkles();
  }

  drawHandOverlay();
}

function beginGarden() {
  if (started) return;

  started = true;
  document.querySelector("#welcome").classList.add("hidden");

  startAudio();
  startCamera();
  startMicrophone();
}

function startCamera() {
  const cameraStatus = document.querySelector("#cameraStatus");

  if (!navigator.mediaDevices?.getUserMedia) {
    cameraStatus.textContent = "请使用 HTTPS 或 localhost";
    document.querySelector("#startStatus").textContent =
      "摄像头需要在 HTTPS 或 localhost 页面中使用。";
    return;
  }

  if (typeof window.ml5?.handpose !== "function") {
    cameraStatus.textContent = "手部识别库未加载";
    console.error(
      "ml5.handpose 不存在。请检查 HTML 中 ml5 脚本是否成功加载，并确认它在 sketch.js 之前加载。"
    );
    return;
  }

  if (video) {
    console.warn("摄像头已经启动，跳过重复启动。");
    return;
  }

  cameraStatus.textContent = "正在连接摄像头…";

  try {
    video = createCapture(
      {
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 },
          facingMode: "user"
        },
        audio: false
      },
      () => {
        checkCameraVideoReady();
      }
    );

    video.parent("cameraView");
    video.elt.setAttribute("playsinline", "");
    video.elt.muted = true;

    // createCapture 回调和 loadeddata 都可能触发检查；
    // loadHandModel 会阻止模型重复初始化。
    video.elt.addEventListener("loadeddata", checkCameraVideoReady);

    video.elt.addEventListener(
      "error",
      event => {
        console.error("摄像头视频元素出错：", event);
        cameraStatus.textContent = "摄像头视频读取失败";
      },
      { once: true }
    );
  } catch (error) {
    console.error("摄像头启动失败：", error);
    cameraStatus.textContent = "摄像头不可用";
  }
}

function checkCameraVideoReady() {
  if (!video?.elt) return;

  const cameraStatus = document.querySelector("#cameraStatus");
  const videoElement = video.elt;

  // 等待视频流真正有尺寸、有画面后，再将视频交给模型。
  if (videoElement.readyState < 2 || videoElement.videoWidth === 0) {
    cameraReady = false;
    cameraStatus.textContent = "摄像头已连接，等待画面就绪…";
    return;
  }

  cameraReady = true;
  cameraStatus.textContent = "摄像头已连接，正在加载手部模型…";
  loadHandModel();
}

function loadHandModel() {
  if (modelReady || modelLoading) return;

  if (!cameraReady || !video?.elt || video.elt.videoWidth === 0) {
    console.warn("摄像头视频尚未就绪，暂不加载手部模型。");
    return;
  }

  if (typeof window.ml5?.handpose !== "function") {
    document.querySelector("#cameraStatus").textContent =
      "手部识别库不可用";
    console.error("window.ml5.handpose 不存在。");
    return;
  }

  modelLoading = true;
  document.querySelector("#cameraStatus").textContent =
    "正在加载手部模型…";

  try {
    handpose = ml5.handpose(video.elt, () => {
      modelReady = true;
      modelLoading = false;

      document.querySelector("#cameraStatus").textContent =
        "手部模型已就绪，请把手放入画面";

      console.log("Handpose 模型加载完成。");
    });

    if (!handpose || typeof handpose.on !== "function") {
      throw new Error(
        "ml5.handpose 没有返回可监听 predict 事件的模型对象。"
      );
    }

    handpose.on("predict", results => {
      predictions = Array.isArray(results) ? results : [];

      if (predictions.length > 0) {
        document.querySelector("#cameraStatus").textContent =
          "已检测到手部";
      } else if (modelReady) {
        document.querySelector("#cameraStatus").textContent =
          "手部模型已就绪，请把手放入画面";
      }
    });

    // 如果模型长时间没有加载完成，给出可排查的状态提示。
    setTimeout(() => {
      if (!modelReady) {
        console.error(
          "手部模型超过 20 秒仍未就绪。请检查浏览器 Console 和 Network 中的模型加载错误。"
        );

        document.querySelector("#cameraStatus").textContent =
          "模型仍在加载，请检查网络或浏览器控制台";
      }
    }, 20000);
  } catch (error) {
    modelLoading = false;
    handpose = null;

    console.error("手部模型初始化失败：", error);
    document.querySelector("#cameraStatus").textContent =
      "模型加载失败";
  }
}

function startMicrophone() {
  if (!navigator.mediaDevices?.getUserMedia) {
    document.querySelector("#startStatus").textContent =
      "番茄拍手授粉需要 HTTPS 和麦克风权限";
    return;
  }

  navigator.mediaDevices.getUserMedia({ audio: true })
    .then(stream => {
      micStream = stream;

      const AudioContextClass =
        window.AudioContext || window.webkitAudioContext;

      if (!AudioContextClass) return;

      if (!audioContext) {
        audioContext = new AudioContextClass();
      }

      micAnalyser = audioContext.createAnalyser();
      micAnalyser.fftSize = 1024;

      const source = audioContext.createMediaStreamSource(stream);
      source.connect(micAnalyser);

      micBuffer = new Uint8Array(micAnalyser.fftSize);
      micReady = true;
    })
    .catch(error => {
      console.warn("麦克风权限未开启：", error);
      document.querySelector("#startStatus").textContent =
        "麦克风未开启：番茄授粉需要允许麦克风权限";
    });
}

/* ---------- 手势识别 ---------- */

function getHandData() {
  if (!predictions.length || !video?.elt) {
    return { found: false, gesture: "none", x: width / 2, y: height * 0.55 };
  }

  const landmarks = predictions[0]?.landmarks;
  if (!landmarks || landmarks.length < 21) {
    return { found: false, gesture: "none", x: width / 2, y: height * 0.55 };
  }

  // 在摄像头原始坐标中计算距离，避免屏幕宽高比改变手势阈值。
  const point = i => ({ x: landmarks[i][0], y: landmarks[i][1] });
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const wrist = point(0);
  const thumbTip = point(4);
  const indexTip = point(8);
  const indexMcp = point(5);
  const middleMcp = point(9);
  const ringMcp = point(13);
  const pinkyMcp = point(17);

  const palmWidth = Math.max(24, dist(indexMcp, pinkyMcp));
  const palmCenter = {
    x: (wrist.x + indexMcp.x + middleMcp.x + ringMcp.x + pinkyMcp.x) / 5,
    y: (wrist.y + indexMcp.y + middleMcp.y + ringMcp.y + pinkyMcp.y) / 5
  };

  const pinchRatio = dist(thumbTip, indexTip) / palmWidth;
  const fingers = [
    [8, 6], [12, 10], [16, 14], [20, 18]
  ];
  let extended = 0;
  let curled = 0;

  for (const [tipId, pipId] of fingers) {
    const tip = point(tipId);
    const pip = point(pipId);
    const tipFromWrist = dist(tip, wrist);
    const pipFromWrist = dist(pip, wrist);
    const tipFromPalm = dist(tip, palmCenter);

    // 同时参考腕部距离和掌心距离，降低侧手、倾斜手掌时的误判。
    if (tipFromWrist > pipFromWrist * 1.12 && tipFromPalm > palmWidth * 1.05) {
      extended++;
    }
    if (tipFromPalm < palmWidth * 1.32) curled++;
  }

  let gesture = "hand";
  if (pinchRatio < 0.30) {
    gesture = "pinch";
  } else if (extended >= 3 && pinchRatio > 0.48) {
    gesture = "open";
  } else if (extended <= 1 && curled >= 3) {
    gesture = "fist";
  }

  const vw = video.elt.videoWidth || 640;
  const vh = video.elt.videoHeight || 480;
  const rawX = map(palmCenter.x, 0, vw, width, 0);
  const rawY = map(palmCenter.y, 0, vh, 0, height);

  // 对掌心位置做指数平滑；手移动较快时提高跟随速度，减少拖尾感。
  if (!smoothedPalm) smoothedPalm = { x: rawX, y: rawY };
  const speed = Math.hypot(rawX - smoothedPalm.x, rawY - smoothedPalm.y);
  const alpha = constrain(map(speed, 0, 90, 0.18, 0.62), 0.18, 0.62);
  smoothedPalm.x = lerp(smoothedPalm.x, rawX, alpha);
  smoothedPalm.y = lerp(smoothedPalm.y, rawY, alpha);

  return { found: true, gesture, x: smoothedPalm.x, y: smoothedPalm.y, pinchRatio };
}
function updateGesture(hand) {
  if (!hand.found) {
    if (millis() - lastHandSeenAt > 180) {
      gestureCandidate = "none";
      gestureCandidateFrames = 0;
      stableGesture = "none";
    }
    hand.gesture = stableGesture;
    return;
  }

  lastHandSeenAt = millis();
  if (hand.gesture === gestureCandidate) {
    gestureCandidateFrames++;
  } else {
    gestureCandidate = hand.gesture;
    gestureCandidateFrames = 1;
  }

  // 约 3 帧确认一次动作，动作释放也同样确认，避免捏合连续触发。
  if (gestureCandidateFrames >= 3) stableGesture = gestureCandidate;
  hand.gesture = stableGesture;

  if (hand.gesture !== lastGesture) {
    lastGesture = hand.gesture;
    gestureStartTime = millis();
  }

  handScreenX = hand.x;
  handScreenY = hand.y;
}
function updateInteractions(hand) {
  if (cropIndex >= CROPS.length) return;

  const now = millis();

  // 一次捏合只播一颗；手松开后才能再次播种。
  if (hand.gesture !== "pinch") {
    pinchArmed = true;
  }

  // 阶段切换期间禁止操作。
  // 倒计时结束后，还需要先松开捏合或鼠标，再进入下一阶段。
  if (stageTransitionActive) {
    const inputReleased =
      (!hand.found || hand.gesture !== "pinch") &&
      !mouseIsPressed;

    if (now >= stageTransitionUntil && inputReleased) {
      stageTransitionActive = false;
      pinchArmed = true;
      lastSeedTime = now;
    } else {
      updateButterfly();
      return;
    }
  }

  const crop = CROPS[cropIndex];

  // 每次完成一次捏合动作，播下一颗种子。
  if (
    hand.found &&
    hand.gesture === "pinch" &&
    pinchArmed &&
    seeds.length < MAX_SEEDS &&
    now - lastSeedTime >= SEED_INTERVAL
  ) {
    sowSeed(hand.x);
    lastSeedTime = now;
    pinchArmed = false;
  }

  // 生长与开花阶段：张掌并抬手。
  if (
    seeds.length > 0 &&
    hand.found &&
    hand.gesture === "open" &&
    hand.y < height * 0.78
  ) {
    if (growth < 1) {
      const lift = constrain(
        map(hand.y, height * 0.78, height * 0.2, 0, 1),
        0,
        1
      );

      let movement = 0;
      if (previousHandX !== null) {
        movement = constrain(abs(hand.x - previousHandX) / 100, 0, 1);
      }

      let growthRate;

      if (crop.type === "sunflower") {
        // 向日葵通过左右移动手掌加快生长。
        growthRate = 0.035 + lift * 0.1 + movement * 0.18;

        // 花盘朝向手掌所在的左右方向。
        const targetAngle = map(hand.x, 0, width, -0.42, 0.42);
        sunflowerAngle = lerp(sunflowerAngle, targetAngle, 0.08);
      } else {
        growthRate = 0.07 + lift * 0.12;
      }

      growth = min(1, growth + growthRate / 30);

      if (frameCount % 8 === 0 && growth < 1) {
        playTone(420 + random(0, 150), 0.035, 0.12, "sine");
        addParticle(
          hand.x + random(-16, 16),
          hand.y,
          "#fff6bd",
          2
        );
      }
    } else if (bloom < 1) {
      // 植株长成后，继续张掌让花朵绽放。
      bloom = min(1, bloom + 0.16 / 30);

      if (frameCount % 8 === 0) {
        addParticle(
          hand.x + random(-18, 18),
          hand.y + random(-12, 12),
          "#fff2a8",
          2
        );
      }
    }
  }

  // 番茄开花后，拍手召唤蝴蝶授粉。
  if (
    crop.type === "tomato" &&
    growth >= 1 &&
    bloom >= 1 &&
    !pollinated
  ) {
    detectClap();
  }

  // 握拳采收；番茄必须先授粉。
  const canHarvest = crop.type !== "tomato" || pollinated;

  if (
    hand.found &&
    hand.gesture === "fist" &&
    growth >= 1 &&
    bloom >= 1 &&
    canHarvest &&
    millis() - gestureStartTime > 450
  ) {
    harvestCrop();
  }

  if (hand.found) {
    previousHandX = hand.x;
  }

  updateButterfly();
}

function sowSeed(x) {
  if (cropIndex >= CROPS.length || stageTransitionActive) return;

  // 每一批新植物开始时重置生长、开花与授粉状态。
  if (seeds.length === 0) {
    growth = 0;
    bloom = 0;
    pollinated = false;
    sunflowerAngle = 0;
    butterflyActive = false;
    previousHandX = null;
  }

  const safeX = constrain(
    x + random(-22, 22),
    width * 0.08,
    width * 0.92
  );

  seeds.push({
    x: safeX,
    phase: random(TWO_PI),
    size: random(0.82, 1.18),
    sway: random(0.7, 1.3)
  });

  playTone(random(620, 920), 0.11, 0.12, "sine");
  addParticle(safeX, groundY(safeX) - 4, "#fff4bd", 8);
}

function harvestCrop() {
  if (cropIndex >= CROPS.length || seeds.length === 0) return;

  const col = flowerColor.toString();

  for (const seed of seeds) {
    addParticle(seed.x, groundY(seed.x) - 100, col, 14);
  }

  playTone(660, 0.25, 0.18, "sine");
  setTimeout(() => playTone(880, 0.32, 0.13, "sine"), 90);

  seeds = [];
  growth = 0;
  bloom = 0;
  pollinated = false;
  sunflowerAngle = 0;
  previousHandX = null;
  butterflyActive = false;

  cropIndex++;
  harvestReady = false;
  pinchArmed = false;

  if (cropIndex < CROPS.length) {
    stageTransitionActive = true;
    stageTransitionUntil = millis() + STAGE_GAP_MS;
    lastSeedTime = millis();
  } else {
    stageTransitionActive = false;
    document.querySelector("#hudTitle").textContent = "花田完成";
    document.querySelector("#hudText").textContent =
      "谢谢你，让这片田野充满了光。";
  }
}

function detectClap() {
  if (!micReady || !micAnalyser || !micBuffer || pollinated) return;

  micAnalyser.getByteTimeDomainData(micBuffer);

  let sum = 0;

  for (let i = 0; i < micBuffer.length; i++) {
    const sample = (micBuffer[i] - 128) / 128;
    sum += sample * sample;
  }

  const rms = Math.sqrt(sum / micBuffer.length);
  const now = millis();

  // 振幅阈值过滤环境底噪，冷却时间避免一次拍手重复触发。
  if (rms > 0.16 && now - lastClapTime > 900) {
    lastClapTime = now;
    pollinated = true;

    butterflyActive = true;
    butterflyX = width * 0.5;
    butterflyY = height * 0.25;
    butterflyLife = 180;

    for (const seed of seeds) {
      addParticle(seed.x, groundY(seed.x) - 100, "#ffe79a", 12);
    }

    playTone(880, 0.18, 0.16, "sine");
  }
}

function updateButterfly() {
  if (!butterflyActive || seeds.length === 0) return;

  const seed = seeds[0];
  const targetY = groundY(seed.x) - 110;

  butterflyX = lerp(butterflyX, seed.x, 0.035);
  butterflyY = lerp(butterflyY, targetY, 0.035);
  butterflyLife--;

  if (butterflyLife <= 0) {
    butterflyActive = false;
  }
}

/* ---------- 梦幻草地背景 ---------- */

function drawDreamyLandscape() {
  // 天空
  for (let y = 0; y < height; y += 8) {
    const t = y / height;
    const c = lerpColor(
      color("#d9f3f2"),
      color("#fff8df"),
      constrain(t * 1.1, 0, 1)
    );

    stroke(c);
    line(0, y, width, y);
  }

  noStroke();
  drawSunGlow(width * 0.78, height * 0.17);

  // 远山
  drawHillLayer(height * 0.34, "#b7d9ad", 0.0017, 45, 0.9);
  drawHillLayer(height * 0.43, "#8fbe83", 0.0024, 55, 2.5);

  // 草地
  const horizon = height * 0.43;

  for (let y = floor(horizon); y < height; y += 5) {
    const t = map(y, horizon, height, 0, 1);
    const c = lerpColor(color("#a8ce79"), color("#537e45"), t);
    stroke(c);
    line(0, y, width, y);
  }

  drawMeadowGlow(horizon);
  drawGrassBlades(horizon);
  drawFloatingLights();
}

function drawSunGlow(x, y) {
  noStroke();

  for (let i = 12; i >= 1; i--) {
    fill(255, 245, 190, 5 + i);
    circle(x, y, i * 29);
  }

  fill("#fff8d9");
  circle(x, y, 32);
}

function drawHillLayer(baseY, hex, frequency, amplitude, offset) {
  noStroke();
  fill(hex);

  beginShape();
  vertex(0, height);
  vertex(0, baseY);

  for (let x = 0; x <= width + 20; x += 12) {
    const n = noise(x * frequency, offset);
    const y =
      baseY -
      n * amplitude -
      sin(x * 0.009 + offset) * amplitude * 0.28;

    vertex(x, y);
  }

  vertex(width, height);
  endShape(CLOSE);
}

function drawMeadowGlow(horizon) {
  noStroke();

  for (let i = 0; i < 7; i++) {
    fill(255, 239, 166, 10 - i);
    ellipse(
      width * 0.5,
      horizon + 30 + i * 23,
      width * (0.34 + i * 0.13),
      34 + i * 8
    );
  }
}

function drawGrassBlades(horizon) {
  randomSeed(12);
  strokeWeight(1);

  const amount = Math.floor(width * 0.16);

  for (let i = 0; i < amount; i++) {
    const x = random(width);
    const y = random(horizon, height);
    const depth = map(y, horizon, height, 0.35, 1.2);
    const bladeHeight = random(8, 30) * depth;
    const sway = sin(windTime * 2 + x * 0.03) * 5 * depth;

    stroke(random() > 0.5 ? "#d4e99a" : "#8eae62");
    line(x, y, x + sway, y - bladeHeight);
  }
}

function drawFloatingLights() {
  noStroke();

  for (let i = 0; i < 24; i++) {
    const x =
      (i * 137 + frameCount * (i % 2 ? 0.12 : -0.08)) % width;
    const y = height * (0.43 + ((i * 53) % 50) / 100);
    const pulse = 2 + sin(frameCount * 0.035 + i) * 1.5;

    fill(255, 244, 177, 75);
    circle(x, y, pulse * 4);
    fill(255, 255, 224, 180);
    circle(x, y, pulse);
  }
}

/* ---------- 植物绘制 ---------- */

function groundY(x) {
  return height * 0.79 + sin(x * 0.006) * height * 0.018;
}

function drawPlants() {
  if (cropIndex >= CROPS.length) return;

  if (seeds.length === 0) {
    if (!stageTransitionActive) drawPlantingHint();
    return;
  }

  const crop = CROPS[cropIndex];

  for (const seed of seeds) {
    const baseY = groundY(seed.x);
    const plantGrowth = constrain(growth + 0.04 * sin(seed.phase), 0, 1);
    const sway = sin(windTime * seed.sway + seed.phase) * 7;

    if (crop.type === "greens") {
      drawGreens(seed, baseY, plantGrowth, sway, bloom);
    } else if (crop.type === "sunflower") {
      drawSunflower(seed, baseY, plantGrowth, sway, bloom);
    } else {
      drawTomato(seed, baseY, plantGrowth, sway, bloom, pollinated);
    }
  }
}

function drawPlantingHint() {
  push();
  textAlign(CENTER);
  noStroke();
  fill(255, 255, 240, 235);
  textSize(15);
  text(
    "🤏 捏合播下一颗，松开后可在其他位置继续播种",
    width / 2,
    height * 0.75
  );
  pop();
}

function drawStageTransition() {
  if (!stageTransitionActive || cropIndex >= CROPS.length) return;

  const previousCrop = CROPS[cropIndex - 1];
  const nextCrop = CROPS[cropIndex];

  const remaining = Math.max(
    0,
    (stageTransitionUntil - millis()) / 1000
  );

  push();
  rectMode(CENTER);
  noStroke();

  fill(255, 255, 255, 190);
  rect(width / 2, height * 0.54, 360, 112, 22);

  textAlign(CENTER, CENTER);
  fill("#477451");
  textSize(20);
  text(`${previousCrop.name} 已收获`, width / 2, height * 0.51);

  fill("#65796b");
  textSize(13);

  const message = remaining > 0
    ? `下一阶段：${nextCrop.name} · 请稍候 ${remaining.toFixed(1)} 秒`
    : `下一阶段：${nextCrop.name} · 松开手势后再捏合播种`;

  text(message, width / 2, height * 0.57);
  pop();
}

function drawStem(x, baseY, topY, sway, thickness = 5) {
  noFill();
  stroke("#4c9b61");
  strokeWeight(thickness);

  bezier(
    x,
    baseY,
    x - 5 + sway * 0.2,
    lerp(baseY, topY, 0.65),
    x + sway,
    lerp(baseY, topY, 0.3),
    x + sway,
    topY
  );
}

function drawGreens(seed, baseY, amount, sway, bloomAmount) {
  const x = seed.x;
  const h = 20 + amount * 112;
  const crownY = baseY - h * 0.42;
  drawStem(x, baseY, baseY - h * 0.62, sway, 4);

  // 青菜采用低矮、层叠的莲座形叶簇，与向日葵的高茎形成明显区别。
  for (let i = 0; i < 9; i++) {
    const angle = map(i, 0, 8, -1.18, 1.18);
    const spread = (18 + amount * 42) * seed.size;
    const leafLen = (28 + amount * 30) * seed.size;
    const leafW = (15 + amount * 12) * seed.size;
    push();
    translate(x + sway * 0.25, crownY + 5);
    rotate(angle);
    noStroke();
    fill(i % 2 ? "#69b96e" : "#91d47c");
    beginShape();
    vertex(0, 0);
    bezierVertex(-leafW * 0.8, -leafLen * 0.28, -leafW * 0.72, -leafLen * 0.88, 0, -leafLen);
    bezierVertex(leafW * 0.72, -leafLen * 0.88, leafW * 0.8, -leafLen * 0.28, 0, 0);
    endShape(CLOSE);
    stroke("#c8efaa");
    strokeWeight(1.15);
    line(0, -2, 0, -leafLen * 0.88);
    noStroke();
    fill("rgba(255,255,255,0.14)");
    ellipse(-leafW * 0.18, -leafLen * 0.48, leafW * 0.18, leafLen * 0.25);
    pop();
  }

  if (bloomAmount > 0.02) {
    drawGlowingFlower(x + sway, baseY - h * 0.88, bloomAmount, seed.size * 0.58, false);
  }
}
function drawSunflower(seed, baseY, amount, sway, bloomAmount) {
  const x = seed.x;
  const stemHeight = 24 + amount * min(height * 0.34, 265);
  const topX = x + sway * 2.5;
  const topY = baseY - stemHeight;

  drawStem(x, baseY, topY, sway, 7);
  drawLeaf(x, baseY - stemHeight * 0.35, -1, amount);
  drawLeaf(x, baseY - stemHeight * 0.58, 1, amount);

  if (bloomAmount > 0.02) {
    push();
    translate(topX, topY);
    rotate(sunflowerAngle);
    drawGlowingFlower(0, 0, bloomAmount, seed.size, true);
    pop();
  }
}

function drawLeaf(x, y, side, amount) {
  push();
  translate(x, y);
  scale(side, 1);
  rotate(-0.25);
  noStroke();
  fill("#58a965");
  beginShape();
  vertex(0, 0);
  bezierVertex(10 * amount, -27 * amount, 42 * amount, -26 * amount, 56 * amount, -8 * amount);
  bezierVertex(43 * amount, 12 * amount, 15 * amount, 12 * amount, 0, 0);
  endShape(CLOSE);
  stroke("#c2edb4");
  strokeWeight(1.3);
  line(0, 0, 48 * amount, -8 * amount);
  pop();
}

function drawGlowingFlower(x, y, opening, size, sunflower) {
  const radius = (sunflower ? 34 : 22) * size * opening;
  if (radius <= 0) return;

  push();
  translate(x, y);
  noStroke();

  // 一层柔光代替每片花瓣分别开阴影，减少 GPU 阴影开销。
  drawingContext.shadowBlur = 18;
  drawingContext.shadowColor = sunflower ? "#ffe889" : flowerColor.toString();
  fill(sunflower ? "rgba(255,224,112,0.18)" : "rgba(255,255,255,0.18)");
  circle(0, 0, radius * 3.0);
  drawingContext.shadowBlur = 0;

  const petalCount = sunflower ? 20 : 10;
  const petalLength = sunflower ? radius * 1.42 : radius * 1.30;
  const petalWidth = sunflower ? radius * 0.48 : radius * 0.62;

  for (let i = 0; i < petalCount; i++) {
    push();
    rotate(TWO_PI * i / petalCount);
    if (sunflower) {
      fill(i % 2 ? "#ffc83d" : "#ffe58a");
      ellipse(0, -radius * 0.64, petalWidth, petalLength);
      fill("rgba(255,255,255,0.28)");
      ellipse(0, -radius * 0.76, petalWidth * 0.25, petalLength * 0.48);
    } else {
      fill(flowerColor);
      ellipse(0, -radius * 0.66, petalWidth, petalLength);
      fill("rgba(255,255,255,0.22)");
      ellipse(-petalWidth * 0.12, -radius * 0.76, petalWidth * 0.22, petalLength * 0.42);
    }
    pop();
  }

  if (sunflower) {
    fill("#684326");
    circle(0, 0, radius * 1.12);
    fill("#b9823d");
    circle(0, 0, radius * 0.82);
    fill("#e5bb68");
    for (let i = 0; i < 22; i++) {
      const a = i * 2.399;
      const r = radius * (0.12 + (i % 4) * 0.07);
      circle(cos(a) * r, sin(a) * r, 2.2 * size);
    }
  } else {
    fill("#ffe58b");
    circle(0, 0, radius * 0.48);
    fill("#fff6cf");
    circle(-radius * 0.07, -radius * 0.07, radius * 0.15);
  }
  pop();

  if (frameCount % 12 === 0 && random() < 0.45) {
    addParticle(x + random(-radius, radius), y + random(-radius, radius), "#fff2a8", 1);
  }
}
function drawTomato(seed, baseY, amount, sway, bloomAmount, isPollinated) {
  const x = seed.x;
  const stemHeight = 22 + amount * min(height * 0.31, 230);
  const topY = baseY - stemHeight;

  drawStem(x, baseY, topY, sway, 7);

  for (let i = 0; i < 5; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const leafY = lerp(baseY, topY, 0.25 + i * 0.12);
    drawTomatoLeaf(x + side * (10 + i * 3), leafY, side, amount);
  }

  if (bloomAmount > 0.02) {
    drawGlowingFlower(
      x + sway,
      topY,
      bloomAmount,
      seed.size * 0.82,
      false
    );

    // 只有拍手授粉后，番茄才结果。
    if (isPollinated) {
      drawTomatoFruit(x, topY, constrain((bloomAmount - 0.35) / 0.65, 0, 1), seed.size);
    }
  }
}

function drawTomatoLeaf(x, y, side, amount) {
  if (amount < 0.12) return;

  push();
  translate(x, y);
  scale(side, 1);
  noStroke();
  fill("#61b96a");

  beginShape();
  vertex(0, 0);
  vertex(17 * amount, -16 * amount);
  vertex(33 * amount, -11 * amount);
  vertex(25 * amount, -2 * amount);
  vertex(42 * amount, 5 * amount);
  vertex(23 * amount, 11 * amount);
  vertex(30 * amount, 23 * amount);
  vertex(12 * amount, 14 * amount);
  endShape(CLOSE);

  stroke("#c9edbd");
  strokeWeight(1);
  line(0, 0, 34 * amount, 5 * amount);
  pop();
}

function drawTomatoFruit(x, y, amount, size) {
  if (amount <= 0) return;

  const fruitSize = (8 + 35 * amount) * size;

  for (let i = 0; i < 3; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const fx = x + side * (23 + i * 14);
    const fy = y + 36 + (i % 2) * 24;

    noStroke();
    fill(255, 112, 91, 35);
    circle(fx, fy, fruitSize * 1.6);

    drawingContext.shadowBlur = 17;
    drawingContext.shadowColor = "#ff6457";
    fill("#ec5149");
    ellipse(fx, fy, fruitSize, fruitSize * 0.9);
    drawingContext.shadowBlur = 0;

    fill("#ffaaa0");
    ellipse(
      fx - fruitSize * 0.18,
      fy - fruitSize * 0.18,
      fruitSize * 0.23,
      fruitSize * 0.16
    );

    fill("#5da85c");

    for (let j = 0; j < 5; j++) {
      push();
      translate(fx, fy - fruitSize * 0.38);
      rotate(TWO_PI * j / 5);
      triangle(0, -fruitSize * 0.17, -5, 4, 5, 4);
      pop();
    }
  }
}

function drawButterfly() {
  if (!butterflyActive) return;

  push();
  translate(
    butterflyX,
    butterflyY + sin(frameCount * 0.18) * 4
  );

  const flap = 0.65 + abs(sin(frameCount * 0.35)) * 0.45;

  noStroke();
  fill("#ffe7a6");
  ellipse(-6, 0, 12 * flap, 8);
  ellipse(6, 0, 12 * flap, 8);

  fill("#8a694a");
  ellipse(0, 0, 3, 11);
  pop();
}

/* ---------- 音效与粒子 ---------- */

function startAudio() {
  try {
    const AudioContextClass =
      window.AudioContext || window.webkitAudioContext;

    if (!AudioContextClass) return;

    if (!audioContext) {
      audioContext = new AudioContextClass();
      masterGain = audioContext.createGain();
      masterGain.gain.value = 0.24;
      masterGain.connect(audioContext.destination);
    } else if (!masterGain) {
      masterGain = audioContext.createGain();
      masterGain.gain.value = 0.24;
      masterGain.connect(audioContext.destination);
    }

    if (audioContext.state === "suspended") {
      audioContext.resume();
    }

    if (!ambientStarted) {
      ambientStarted = true;
      playTone(220, 2.5, 0.025, "sine");
      playTone(329.63, 2.8, 0.014, "sine");
    }
  } catch (error) {
    console.warn("音频初始化失败：", error);
  }
}

function playTone(frequency, duration, volume, wave = "sine") {
  if (!audioContext || !masterGain) return;

  try {
    const now = audioContext.currentTime;
    const oscillator = audioContext.createOscillator();
    const gain = audioContext.createGain();

    oscillator.type = wave;
    oscillator.frequency.setValueAtTime(frequency, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(
      Math.max(0.0002, volume),
      now + 0.025
    );
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    oscillator.connect(gain);
    gain.connect(masterGain);
    oscillator.start(now);
    oscillator.stop(now + duration + 0.04);
  } catch (error) {
    console.warn("播放音效失败：", error);
  }
}

function addParticle(x, y, hex, count = 1) {
  for (let i = 0; i < count; i++) {
    particles.push({
      x,
      y,
      vx: random(-34, 34),
      vy: random(-75, -14),
      life: 1,
      size: random(2, 7),
      color: color(hex)
    });
  }

  if (particles.length > 180) {
    particles.splice(0, particles.length - 180);
  }
}

function updateAndDrawParticles() {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];

    p.x += p.vx / 30;
    p.y += p.vy / 30;
    p.vx *= 0.985;
    p.vy += 0.35;
    p.life -= 0.012;

    noStroke();
    drawingContext.shadowBlur = 14;
    drawingContext.shadowColor = p.color.toString();

    fill(
      red(p.color),
      green(p.color),
      blue(p.color),
      210 * p.life
    );

    circle(p.x, p.y, p.size * p.life);
    drawingContext.shadowBlur = 0;

    if (p.life <= 0) {
      particles.splice(i, 1);
    }
  }
}

function drawAmbientSparkles() {
  for (let i = 0; i < 20; i++) {
    const x = (i * 97 + frameCount * 0.25) % width;
    const y = height * 0.56 + sin(frameCount * 0.025 + i) * 34;

    noStroke();
    fill(255, 248, 192, 100);
    circle(x, y, 2 + sin(frameCount * 0.04 + i) * 1.4);
  }
}

function drawHandTrail() {
  if (!predictions.length) return;

  noStroke();

  for (let i = 0; i < 5; i++) {
    fill(255, 245, 190, 70 - i * 11);
    circle(handScreenX, handScreenY, 12 + i * 9);
  }
}

/* ---------- 摄像头浮窗追踪线 ---------- */

function drawHandOverlay() {
  const canvas = document.querySelector("#handOverlay");
  const box = document.querySelector("#cameraView");

  if (!canvas || !box) return;

  const rect = box.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const targetW = Math.max(1, Math.floor(rect.width * dpr));
  const targetH = Math.max(1, Math.floor(rect.height * dpr));

  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);

  if (!predictions.length || !video || !video.elt) return;

  const points = predictions[0].landmarks;
  const vw = video.elt.videoWidth || 640;
  const vh = video.elt.videoHeight || 480;
  const scale = Math.max(rect.width / vw, rect.height / vh);
  const offsetX = (rect.width - vw * scale) / 2;
  const offsetY = (rect.height - vh * scale) / 2;

  const mapped = points.map(p => ({
    x: rect.width - (offsetX + p[0] * scale),
    y: offsetY + p[1] * scale
  }));

  const bones = [
    [0, 1], [1, 2], [2, 3], [3, 4],
    [0, 5], [5, 6], [6, 7], [7, 8],
    [5, 9], [9, 10], [10, 11], [11, 12],
    [9, 13], [13, 14], [14, 15], [15, 16],
    [13, 17], [17, 18], [18, 19], [19, 20],
    [0, 17]
  ];

  ctx.strokeStyle = "rgba(111, 224, 145, 0.95)";
  ctx.lineWidth = 2;

  for (const [a, b] of bones) {
    ctx.beginPath();
    ctx.moveTo(mapped[a].x, mapped[a].y);
    ctx.lineTo(mapped[b].x, mapped[b].y);
    ctx.stroke();
  }

  for (const point of mapped) {
    ctx.beginPath();
    ctx.fillStyle = "#fff9cf";
    ctx.arc(point.x, point.y, 2.5, 0, Math.PI * 2);
    ctx.fill();
  }
}

/* ---------- UI 与辅助 ---------- */

function updateHud(hand) {
  const title = document.querySelector("#hudTitle");
  const text = document.querySelector("#hudText");

  if (cropIndex >= CROPS.length) {
    title.textContent = "花田完成";
    text.textContent = "谢谢你，让这片田野充满了光。";
    return;
  }

  if (stageTransitionActive) {
    title.textContent = `✦ 下一阶段：${CROPS[cropIndex].name}`;
    text.textContent = "阶段切换中，请先松开手势，稍后再捏合播种。";
    return;
  }

  const crop = CROPS[cropIndex];
  title.textContent =
    `✦ ${crop.name} · 种子 ${seeds.length}/${MAX_SEEDS}`;

  if (seeds.length === 0) {
    if (!modelReady) {
      text.textContent = "摄像头或手部模型加载中；也可以点击草地播种。";
    } else {
      text.textContent = "🤏 捏合播下一颗，松开后可继续播种";
    }
    return;
  }

  if (growth < 1) {
    if (crop.type === "sunflower") {
      text.textContent =
        "🖐 张开手掌并抬高，左右移动手掌，让向日葵追随阳光生长";
    } else {
      text.textContent = "🖐 张开手掌并抬高，让植物生长";
    }
    return;
  }

  if (bloom < 1) {
    text.textContent = "🖐 继续张开手掌，让花朵完全绽放";
    return;
  }

  if (crop.type === "tomato" && !pollinated) {
    text.textContent = micReady
      ? "👏 花已盛开，拍手召唤蝴蝶授粉"
      : "请允许麦克风权限，再拍手为番茄授粉";
    return;
  }

  text.textContent = "✊ 植物已成熟，握拳采收";
}

function isOverInterface(x, y) {
  const elements = ["colorPanel", "cameraWindow", "welcome", "hud"];

  for (const id of elements) {
    const element = document.getElementById(id);

    if (!element || element.classList.contains("hidden")) continue;

    const rect = element.getBoundingClientRect();

    if (
      x >= rect.left &&
      x <= rect.right &&
      y >= rect.top &&
      y <= rect.bottom
    ) {
      return true;
    }
  }

  return false;
}

function glow(hex, amount) {
  drawingContext.shadowBlur = amount;
  drawingContext.shadowColor = hex;
}

function distance(x1, y1, x2, y2) {
  return Math.hypot(x2 - x1, y2 - y1);
}

function setupCameraDrag() {
  const panel = document.querySelector("#cameraWindow");
  const header = document.querySelector("#cameraHeader");

  let dragging = false;
  let startX = 0;
  let startY = 0;
  let initialLeft = 0;
  let initialTop = 0;

  header.addEventListener("pointerdown", event => {
    dragging = true;

    const rect = panel.getBoundingClientRect();
    startX = event.clientX;
    startY = event.clientY;
    initialLeft = rect.left;
    initialTop = rect.top;

    panel.style.left = `${rect.left}px`;
    panel.style.top = `${rect.top}px`;
    panel.style.right = "auto";

    header.setPointerCapture(event.pointerId);
  });

  header.addEventListener("pointermove", event => {
    if (!dragging) return;

    const left = constrain(
      initialLeft + event.clientX - startX,
      0,
      window.innerWidth - panel.offsetWidth
    );

    const top = constrain(
      initialTop + event.clientY - startY,
      0,
      window.innerHeight - 60
    );

    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
  });

  header.addEventListener("pointerup", () => {
    dragging = false;
  });

  header.addEventListener("pointercancel", () => {
    dragging = false;
  });
}

// 鼠标单击只播一颗；阶段切换期间不能绕过等待。
function mousePressed(event) {
  if (
    event?.target?.closest?.(
      "#startButton, #petalColor, #cameraWindow, #colorPanel, #hud"
    )
  ) {
    return;
  }

  if (
    started &&
    cropIndex < CROPS.length &&
    !stageTransitionActive &&
    !isOverInterface(mouseX, mouseY)
  ) {
    sowSeed(mouseX);
    lastSeedTime = millis();
  }
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}