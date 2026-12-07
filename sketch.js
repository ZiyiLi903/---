const CROPS = [
  { name: "星光小青菜", type: "greens" },
  { name: "金色向日葵", type: "sunflower" },
  { name: "红果番茄", type: "tomato" }
];

let video;
let handLandmarker = null;
let predictions = [];
let cameraReady = false;
let modelReady = false;
let modelLoading = false;
let started = false;

// 手部检测：只在视频有新帧时推理
let lastVideoTime = -1;
let detectRunning = false;

// 报错信息
let modelError = "";
let cameraError = "";

// 摄像头参数：先低分辨率换速度，重试时退回系统默认最兼容
let cameraRequest = {
  width: { ideal: 640 },
  height: { ideal: 360 },
  facingMode: "user"
};
let cameraGeneration = 0;

let cropIndex = 0;
let seeds = [];
let particles = [];
let growth = 0;
let bloom = 0;
let pollinated = false;
let flowerColor;

// 白菜：开花之后的籽荚
let podGrowth = 0;

// 番茄：授粉进度 → 结果进度 → 花瓣淡出
let pollination = 0;
let fruitGrowth = 0;

// 蝴蝶
let butterflies = [];
const MAX_BUTTERFLIES = 6;
const BUTTERFLY_COLORS = ["#ffd36e", "#8ecbff", "#ffb3c6", "#c9b3ff", "#a9e6b6", "#ff9e5e"];

// 配色盘：一套颜色决定花瓣、果实、光点
const PALETTES = [
  { name: "暖阳金黄", bloom: "#f6c453", fruit: "#ef8b3c" },
  { name: "蜜桃珊瑚", bloom: "#ff9f8c", fruit: "#e8614f" },
  { name: "薄荷青柠", bloom: "#8fd9ab", fruit: "#5fb87a" },
  { name: "薰衣草紫", bloom: "#b7a4e6", fruit: "#8d6fd0" },
  { name: "奶油白", bloom: "#f2e6c8", fruit: "#d9b46e" }
];

let paletteIndex = 0;
let petalSoft;     // 浅花瓣：小白菜、番茄的小白花
let petalRich;     // 饱和花瓣：向日葵
let fruitPalette;  // 果实
let sparkPalette;  // 光点

function applyPalette(index) {
  paletteIndex = index % PALETTES.length;
  const palette = PALETTES[paletteIndex];

  petalRich = color(palette.bloom);
  petalSoft = lerpColor(color(palette.bloom), color("#fffdf6"), 0.78);
  fruitPalette = color(palette.fruit);
  sparkPalette = lerpColor(color(palette.bloom), color("#fffbe8"), 0.55);

  // 旧代码里用 flowerColor 的地方保持兼容
  flowerColor = petalRich;
}

let lastSeedTime = 0;
let lastGesture = "none";
let gestureStartTime = 0;

// 捏合迟滞：进入阈值置位，越过退出阈值才复位
let pinchLatch = false;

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


const MAX_SEEDS = 22;
const SEED_INTERVAL = 180;
const STAGE_GAP_MS = 2200;

function buildPaletteSwatches() {
  const row = document.querySelector("#paletteRow");
  const label = document.querySelector("#paletteName");
  if (!row) return;

  row.innerHTML = "";

  PALETTES.forEach((palette, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "palette-swatch" + (index === paletteIndex ? " active" : "");
    button.title = palette.name;
    button.setAttribute(
      "aria-label",
      "配色：" + palette.name
    );
    button.style.background =
      "radial-gradient(circle at 32% 30%, " +
      palette.bloom + " 0 46%, " + palette.fruit + " 64% 100%)";

    button.addEventListener("click", () => {
      applyPalette(index);

      if (label) label.textContent = PALETTES[index].name;

      row.querySelectorAll(".palette-swatch").forEach((element, i) => {
        element.classList.toggle("active", i === index);
      });
    });

    row.appendChild(button);
  });

  if (label) label.textContent = PALETTES[paletteIndex].name;
}

function setup() {
  const canvas = createCanvas(windowWidth, windowHeight);
  canvas.parent("stage");
  pixelDensity(1); // 高分屏限制为 1，显著降低全屏绘制成本
  frameRate(30);

  applyPalette(0);
  buildPaletteSwatches();

  document.querySelector("#startButton").addEventListener("click", beginGarden);

  const retryButton = document.querySelector("#cameraRetry");
  if (retryButton) {
    retryButton.addEventListener("click", event => {
      event.stopPropagation();
      restartCamera();
    });
  }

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

  if (video) {
    console.warn("摄像头已经启动，跳过重复启动。");
    return;
  }

  cameraStatus.textContent = "正在连接摄像头…";

  try {
    video = createCapture(
      {
        video: cameraRequest,
        audio: false
      },
      () => {
        checkCameraVideoReady();
      }
    );

    video.parent("cameraView");
    video.elt.setAttribute("playsinline", "");
    video.elt.muted = true;

    // 摄像头刚创建就并行加载模型，不等首帧。
    loadHandModel();

    // createCapture 回调和 loadeddata 都可能触发检查；
    // loadHandModel 会阻止模型重复初始化。
    video.elt.addEventListener("loadeddata", checkCameraVideoReady);

    // 给这一轮打上编号，避免旧计时器误伤新建的 video。
    const attemptToken = ++cameraGeneration;

    // 一有画面就清掉错误状态。
    video.elt.addEventListener("playing", () => {
      if (attemptToken !== cameraGeneration) return;
      cameraError = "";
      const retry = document.querySelector("#cameraRetry");
      if (retry) retry.hidden = true;
    });

    // 笔记本摄像头常常 2~4 秒才出第一帧，这里只观察、不打断。
    setTimeout(async () => {
      if (attemptToken !== cameraGeneration || !video?.elt) return;
      if (video.elt.videoWidth !== 0) return;
      if (cameraError) return;
      showCameraError(await diagnoseCamera());
    }, 8000);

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

function describeCameraError(error) {
  const name = error?.name || "";

  if (name === "NotAllowedError" || name === "SecurityError") {
    return "摄像头权限被拒绝：点地址栏左侧的相机图标，允许后点「重试」";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "系统里没有可用的摄像头设备";
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return "摄像头被其他程序占用：关掉微信、QQ、会议软件后点「重试」";
  }
  if (name === "OverconstrainedError") {
    return "摄像头不支持这个分辨率";
  }
  return "摄像头启动失败：" + (error?.message || name || "未知原因");
}

function showCameraError(message) {
  cameraError = message;

  const status = document.querySelector("#cameraStatus");
  status.textContent = message;
  status.title = message;

  const retry = document.querySelector("#cameraRetry");
  if (retry) retry.hidden = false;

  console.error("摄像头问题：", message);
}

async function diagnoseCamera() {
  // 不打开摄像头，只查权限状态和设备数量，避免和 p5 抢设备。
  let permission = "unknown";

  try {
    if (navigator.permissions?.query) {
      const result = await navigator.permissions.query({ name: "camera" });
      permission = result.state;
    }
  } catch (error) {
    permission = "unknown";
  }

  let devices = 0;
  try {
    const list = await navigator.mediaDevices.enumerateDevices();
    devices = list.filter(d => d.kind === "videoinput").length;
  } catch (error) {
    devices = 0;
  }

  if (permission === "denied") {
    return "摄像头权限被拒绝：点地址栏左侧的相机图标，允许后点「重试」";
  }
  if (devices === 0) {
    return "系统里没有可用的摄像头设备";
  }
  return "摄像头没有画面：多半被微信、QQ、会议软件占用，关掉后点「重试」";
}

function restartCamera() {
  cameraError = "";
  modelError = "";
  cameraGeneration++;

  // 重试时用最宽松的参数，兼容性最好。
  cameraRequest = true;

  const retry = document.querySelector("#cameraRetry");
  if (retry) retry.hidden = true;

  if (video) {
    try {
      const stream = video.elt?.srcObject;
      if (stream) stream.getTracks().forEach(track => track.stop());
      video.remove();
    } catch (error) {
      console.warn("释放旧摄像头失败：", error);
    }
    video = null;
  }

  modelReady = false;
  modelLoading = false;
  handLandmarker = null;
  predictions = [];
  detectRunning = false;

  startCamera();
  loadHandModel();
}

function loadHandModel() {
  if (modelReady || modelLoading) return;
  if (!video?.elt) return;

  modelLoading = true;
  document.querySelector("#cameraStatus").textContent = "正在加载手部模型…";

  // 本地加载，不再访问外网：模型与 WASM 都在项目目录里。
  (async () => {
    try {
      const vision = await import("./vendor/vision_bundle.mjs");
      const fileset = await vision.FilesetResolver.forVisionTasks("./vendor/wasm");

      const options = {
        baseOptions: {
          modelAssetPath: "./models/hand_landmarker.task",
          delegate: "GPU"
        },
        runningMode: "VIDEO",
        numHands: 1,
        minHandDetectionConfidence: 0.5,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5
      };

      try {
        handLandmarker = await vision.HandLandmarker.createFromOptions(fileset, options);
      } catch (gpuError) {
        // 部分显卡不支持 GPU delegate，退回 CPU 也能跑。
        console.warn("GPU 初始化失败，改用 CPU：", gpuError);
        options.baseOptions.delegate = "CPU";
        handLandmarker = await vision.HandLandmarker.createFromOptions(fileset, options);
      }

      modelReady = true;
      modelLoading = false;
      modelError = "";

      if (!cameraError) {
        document.querySelector("#cameraStatus").textContent =
          "手部模型已就绪，请把手放入画面";
      }

      console.log("手部模型加载完成。");
      startHandDetection();
    } catch (error) {
      modelLoading = false;
      handLandmarker = null;
      modelError = String(error?.message || error || "未知错误");

      console.error("手部模型初始化失败：", error);

      const status = document.querySelector("#cameraStatus");
      status.textContent = "模型加载失败";
      status.title = modelError; // 鼠标悬停可看完整原因
    }
  })();
}

function startHandDetection() {
  if (detectRunning) return;
  detectRunning = true;

  const loop = () => {
    if (!handLandmarker || !video?.elt) {
      requestAnimationFrame(loop);
      return;
    }

    const element = video.elt;

    // 摄像头没画面时不做推理，也不覆盖错误提示。
    if (element.videoWidth === 0) {
      requestAnimationFrame(loop);
      return;
    }

    // 只在视频有新帧时才推理，避免同一帧重复计算。
    if (element.readyState >= 2 && element.currentTime !== lastVideoTime) {
      lastVideoTime = element.currentTime;

      try {
        const result = handLandmarker.detectForVideo(element, performance.now());

        const vw = element.videoWidth || 640;
        const vh = element.videoHeight || 480;

        if (result?.landmarks?.length) {
          // 转成和原来一样的像素坐标格式，手势逻辑不用改。
          predictions = [
            {
              landmarks: result.landmarks[0].map(p => [p.x * vw, p.y * vh, p.z || 0])
            }
          ];

          if (!cameraError) {
            document.querySelector("#cameraStatus").textContent = "已检测到手部";
          }
        } else {
          predictions = [];

          if (modelReady && !cameraError) {
            document.querySelector("#cameraStatus").textContent =
              "手部模型已就绪，请把手放入画面";
          }
        }
      } catch (error) {
        console.warn("手部推理出错：", error);
      }
    }

    requestAnimationFrame(loop);
  };

  loop();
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

  // 捏合改迟滞判定：捏到 0.40 以内才算合上，
  // 张到 0.62 以外才算松开，中间带不生效。
  if (!pinchLatch && pinchRatio < 0.40) {
    pinchLatch = true;
  } else if (pinchLatch && pinchRatio > 0.62) {
    pinchLatch = false;
  }

  let gesture = "hand";
  if (pinchLatch) {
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
  const alpha = constrain(map(speed, 0, 60, 0.35, 0.85), 0.35, 0.85);
  smoothedPalm.x = lerp(smoothedPalm.x, rawX, alpha);
  smoothedPalm.y = lerp(smoothedPalm.y, rawY, alpha);

  return { found: true, gesture, x: smoothedPalm.x, y: smoothedPalm.y, pinchRatio };
}
function updateGesture(hand) {
  if (!hand.found) {
    if (millis() - lastHandSeenAt > 150) {
      gestureCandidate = "none";
      gestureCandidateFrames = 0;
      stableGesture = "none";
      pinchLatch = false;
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

  // 2 帧确认一次动作，既压住抖动，又不会拖慢响应。
  if (gestureCandidateFrames >= 2) stableGesture = gestureCandidate;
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

  // 阶段切换期间禁止操作。
  // 倒计时结束后，还需要先松开捏合或鼠标，再进入下一阶段。
  if (stageTransitionActive) {
    const inputReleased =
      (!hand.found || hand.gesture !== "pinch") &&
      !mouseIsPressed;

    if (now >= stageTransitionUntil && inputReleased) {
      stageTransitionActive = false;
      lastSeedTime = now;
    } else {
      updateButterfly();
      return;
    }
  }

  const crop = CROPS[cropIndex];

  // 按住不放就持续播种：每 180ms 落一颗，松手即停。
  if (
    hand.found &&
    hand.gesture === "pinch" &&
    seeds.length < MAX_SEEDS &&
    now - lastSeedTime >= SEED_INTERVAL
  ) {
    sowSeed(hand.x);
    lastSeedTime = now;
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
        growthRate = 0.09 + lift * 0.18 + movement * 0.3;

        // 花盘朝向手掌所在的左右方向。
        const targetAngle = map(hand.x, 0, width, -0.42, 0.42);
        sunflowerAngle = lerp(sunflowerAngle, targetAngle, 0.08);
      } else {
        growthRate = 0.14 + lift * 0.24;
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
      bloom = min(1, bloom + 0.34 / 30);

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

  // 白菜：花谢后结荚，继续张掌让荚长大。
  if (
    crop.type === "greens" &&
    growth >= 1 &&
    bloom >= 0.98 &&
    podGrowth < 1 &&
    hand.found &&
    hand.gesture === "open" &&
    hand.y < height * 0.78
  ) {
    podGrowth = min(1, podGrowth + 0.34 / 30);

    if (frameCount % 10 === 0) {
      addParticle(hand.x + random(-18, 18), hand.y, sparkPalette.toString(), 1);
    }
  }

  // 番茄开花后，拍手召蝴蝶；结果前一直可以拍。
  if (crop.type === "tomato" && growth >= 1 && bloom >= 1 && fruitGrowth < 1) {
    detectClap();
  }

  // 采收条件：白菜要等籽荚长成，番茄要等果实长成。
  const canHarvest =
    crop.type === "greens"
      ? podGrowth >= 1
      : crop.type === "tomato"
      ? fruitGrowth >= 1
      : true;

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
    podGrowth = 0;
    pollination = 0;
    fruitGrowth = 0;
    pollinated = false;
    sunflowerAngle = 0;
    butterflies = [];
    previousHandX = null;
  }

  const safeX = constrain(
    x + random(-40, 40),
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
  podGrowth = 0;
  pollination = 0;
  fruitGrowth = 0;
  pollinated = false;
  sunflowerAngle = 0;
  previousHandX = null;
  butterflies = [];

  cropIndex++;
  harvestReady = false;
  pinchLatch = false;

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
  if (!micReady || !micAnalyser || !micBuffer) return;
  if (fruitGrowth >= 1) return;

  micAnalyser.getByteTimeDomainData(micBuffer);

  let sum = 0;

  for (let i = 0; i < micBuffer.length; i++) {
    const sample = (micBuffer[i] - 128) / 128;
    sum += sample * sample;
  }

  const rms = Math.sqrt(sum / micBuffer.length);
  const now = millis();

  // 振幅阈值过滤底噪；冷却避免一次拍手算两次
  if (rms > 0.16 && now - lastClapTime > 700) {
    lastClapTime = now;

    if (spawnButterfly()) {
      playTone(820 + butterflies.length * 40, 0.16, 0.13, "sine");

      const spot = tomatoFlowerSpot();
      addParticle(spot.x, spot.y - 40, sparkPalette.toString(), 5);
    }
  }
}

function updateButterfly() {
  if (!butterflies.length) return;

  const spot = tomatoFlowerSpot();
  let resting = 0;

  for (const b of butterflies) {
    // 结果之后蝴蝶陆续飞走
    if (fruitGrowth > 0.5) b.leaving = true;

    if (b.leaving) {
      b.x += (b.x < width / 2 ? -2.6 : 2.6);
      b.y -= 1.4;
      continue;
    }

    if (b.landed) {
      b.rest += 1 / 30;
      resting++;
      continue;
    }

    const target = butterflyRestPos(spot, b.slot);
    const dx = target.x - b.x;
    const dy = target.y - b.y;
    const distance = Math.hypot(dx, dy);

    if (distance < 12) {
      b.landed = true;
      b.x = target.x;
      b.y = target.y;
      addParticle(b.x, b.y, sparkPalette.toString(), 2);
      continue;
    }

    // 朝花飞，带一点左右摇摆
    const speed = min(3.4, 0.8 + distance * 0.014);
    b.x += (dx / distance) * speed + sin(frameCount * 0.07 + b.phase) * 0.9;
    b.y += (dy / distance) * speed + cos(frameCount * 0.05 + b.phase) * 0.6;
  }

  // 飞走的蝴蝶移出画面后清理掉
  for (let i = butterflies.length - 1; i >= 0; i--) {
    const b = butterflies[i];
    if (b.leaving && (b.x < -80 || b.x > width + 80 || b.y < -80)) {
      butterflies.splice(i, 1);
    }
  }

  // 停在花上的蝴蝶越多，授粉越快
  if (resting > 0) {
    pollination = min(1, pollination + resting * 0.014);
  }

  // 授粉完成才开始结果，果实长大、花随之谢掉
  if (pollination >= 1 && fruitGrowth < 1) {
    fruitGrowth = min(1, fruitGrowth + 0.04);

    if (frameCount % 6 === 0) {
      addParticle(
        spot.x + random(-26, 26),
        spot.y + random(6, 44),
        fruitPalette.toString(),
        1
      );
    }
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
    "🤏 捏住不放，种子会一颗颗落到手边",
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
  const roseTop = baseY - h * 0.62;

  // 抽薹：开花后花茎继续往上抽
  const bolt = bloomAmount * 92;
  const stemTop = roseTop - bolt;
  const flowerX = x + sway * 1.5;

  drawStem(x, baseY, stemTop, sway, 4);

  // 莲座叶：九片层层叠叠
  for (let i = 0; i < 12; i++) {
    const angle = map(i, 0, 11, -1.34, 1.34);
    const leafLen = (26 + amount * 28) * seed.size;
    const leafW = (17 + amount * 14) * seed.size;

    push();
    translate(x + sway * 0.25, roseTop + 5);
    rotate(angle);
    noStroke();
    fill(i % 2 ? "#69b96e" : "#91d47c");

    beginShape();
    vertex(0, 0);
    bezierVertex(-leafW * 0.8, -leafLen * 0.28, -leafW * 0.72, -leafLen * 0.88, 0, -leafLen);
    bezierVertex(leafW * 0.72, -leafLen * 0.88, leafW * 0.8, -leafLen * 0.28, 0, 0);
    endShape(CLOSE);

    // 叶脉与叶面高光
    stroke("#d9f6bf");
    strokeWeight(1.1);
    line(0, -2, 0, -leafLen * 0.86);

    noStroke();
    fill(255, 255, 255, 32);
    ellipse(-leafW * 0.16, -leafLen * 0.46, leafW * 0.2, leafLen * 0.3);
    pop();

    // 内圈的小嫩叶，堆出菜心的层次
    if (i % 2 === 0) {
      push();
      translate(x + sway * 0.2, roseTop + 8);
      rotate(angle * 0.85);
      noStroke();
      fill("#a5dc8a");
      const innerLen = leafLen * 0.56;
      const innerW = leafW * 0.78;
      beginShape();
      vertex(0, 0);
      bezierVertex(-innerW * 0.7, -innerLen * 0.3, -innerW * 0.6, -innerLen * 0.8, 0, -innerLen);
      bezierVertex(innerW * 0.6, -innerLen * 0.8, innerW * 0.7, -innerLen * 0.3, 0, 0);
      endShape(CLOSE);
      pop();
    }
  }

  if (podGrowth > 0.02) {
    drawSeedPods(flowerX, stemTop + 8, podGrowth, seed.size);
  }

  if (bloomAmount > 0.02) {
    drawCabbageBloom(flowerX, stemTop, bloomAmount, seed.size);
  }
}

// 小白菜的花：十字形四瓣小白花，聚成一小簇
function drawCabbageBloom(x, y, amount, size) {
  const fade = max(0, 1 - podGrowth * 0.92); // 结荚后花谢
  if (fade <= 0.04) return;

  push();
  translate(x, y);

  const petals = 7;
  const spread = 1.12;

  // 花轴：一根主梗，顶端散成一小把
  stroke("#8dc97c");
  strokeWeight(1.8);
  line(0, 6, 0, -10 * amount * size);

  noStroke();
  fill(255, 253, 235, 60 * fade);
  circle(0, -14 * amount * size, 54 * amount * size);

  for (let i = 0; i < petals; i++) {
    const a = map(i, 0, petals - 1, -spread, spread);
    const len = (20 + (i % 2) * 11) * amount * size;
    const hx = sin(a) * len;
    const hy = -10 * amount * size - cos(a) * len * 0.75;
    const s = (9.2 + (i % 3) * 1.5) * min(1, amount * 1.1) * size * fade;

    // 小花梗
    stroke("#8dc97c");
    strokeWeight(1.4);
    line(0, -10 * amount * size, hx, hy);

    noStroke();

    // 四片十字花瓣
    for (let p = 0; p < 4; p++) {
      push();
      translate(hx, hy);
      rotate(p * PI / 2 + i * 0.5);
      fill(petalSoft);
      ellipse(0, -s * 0.62, s * 0.86, s * 1.5);
      pop();
    }

    // 花瓣上的高光
    fill(255, 255, 255, 150 * fade);
    circle(hx - s * 0.16, hy - s * 0.3, s * 0.5);

    // 花心
    fill("#ffe8a0");
    circle(hx, hy, s * 0.62);
    fill("#f6c86a");
    circle(hx, hy, s * 0.26);
  }

  pop();
}

// 籽荚：细长、微弯的角果
// 结籽荚：花谢后在花茎顶端垂下几只细长的角果
function drawSeedPods(x, y, amount, size) {
  push();
  translate(x, y);

  const podLight = lerpColor(color("#d7ee95"), color("#fbeeb4"), amount);
  const podBody = lerpColor(color("#b2de78"), color("#ecd79b"), amount);
  const podEdge = lerpColor(color("#7fa94f"), color("#b39a55"), amount);
  const podSeed = lerpColor(podBody, color("#8a6f34"), 0.26);

  const pods = [
    { dx: -16, dy: 1, angle: -0.72, len: 34, w: 5.6 },
    { dx: 14, dy: 6, angle: 0.66, len: 31, w: 5.2 },
    { dx: -3, dy: 11, angle: -0.1, len: 38, w: 6.0 },
    { dx: 7, dy: 16, angle: 0.32, len: 27, w: 4.8 }
  ];

  for (const p of pods) {
    const len = p.len * amount * size;
    const w = p.w * amount * size;

    push();
    translate(p.dx * amount * size, p.dy * amount * size);
    rotate(p.angle);

    // 荚柄
    stroke(podEdge);
    strokeWeight(1.6);
    line(0, 0, 0, -6 * amount);

    // 荚体：等宽的胶囊形，末梢收成一小尖
    noStroke();
    fill(podBody);
    rect(-w, -len, w * 2, len, w);
    beginShape();
    vertex(-w * 0.6, -len + 1);
    vertex(0, -len - 4 * amount * size);
    vertex(w * 0.6, -len + 1);
    endShape(CLOSE);

    // 受光的左半侧
    fill(podLight);
    rect(-w, -len + w, w * 1.02, len - w * 2, w * 0.9);

    // 中缝
    stroke(podEdge);
    strokeWeight(1);
    line(0, -6, 0, -len + 2);

    // 一粒粒鼓起的种子
    noStroke();
    for (let k = 1; k <= 4; k++) {
      fill(podSeed);
      const py = -len * (0.13 + k * 0.18);
      ellipse(0, py, w * 1.5, 3.4 * amount * size);
    }

    pop();
  }

  pop();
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

  // 一层柔光代替逐片花瓣开阴影
  drawingContext.shadowBlur = 18;
  drawingContext.shadowColor = (sunflower ? petalRich : petalSoft).toString();
  fill(red(sunflower ? petalRich : petalSoft), green(sunflower ? petalRich : petalSoft), blue(sunflower ? petalRich : petalSoft), 46);
  circle(0, 0, radius * 3.0);
  drawingContext.shadowBlur = 0;

  const petalCount = sunflower ? 20 : 10;
  const petalLength = sunflower ? radius * 1.44 : radius * 1.32;
  const petalWidth = sunflower ? radius * 0.46 : radius * 0.6;

  // 外层花瓣
  for (let i = 0; i < petalCount; i++) {
    push();
    rotate(TWO_PI * i / petalCount);

    if (sunflower) {
      fill(lerpColor(petalRich, color("#fff3c4"), i % 2 ? 0.42 : 0.08));
      ellipse(0, -radius * 0.64, petalWidth, petalLength);
      fill(255, 255, 255, 60);
      ellipse(0, -radius * 0.8, petalWidth * 0.22, petalLength * 0.44);
    } else {
      fill(petalSoft);
      ellipse(0, -radius * 0.66, petalWidth, petalLength);
      fill(255, 255, 255, 86);
      ellipse(-petalWidth * 0.1, -radius * 0.78, petalWidth * 0.2, petalLength * 0.4);
    }
    pop();
  }

  // 内层花瓣，错开半个角度，花看起来更厚
  if (!sunflower) {
    for (let i = 0; i < petalCount / 2; i++) {
      push();
      rotate(TWO_PI * i / (petalCount / 2) + PI / 3);
      fill(petalSoft);
      ellipse(0, -radius * 0.42, petalWidth * 0.76, petalLength * 0.62);
      pop();
    }
  }

  if (sunflower) {
    fill("#6c4526");
    circle(0, 0, radius * 1.14);
    fill("#a8773c");
    circle(0, 0, radius * 0.86);

    // 花盘上的籽粒排列
    for (let i = 0; i < 26; i++) {
      const a = i * 2.399;
      const r = radius * (0.1 + (i % 5) * 0.062);
      fill(i % 2 ? "#e8c179" : "#c99a52");
      circle(cos(a) * r, sin(a) * r, 2.4 * size);
    }
  } else {
    // 番茄的小黄花：花心偏橙黄
    fill("#f5d98a");
    circle(0, 0, radius * 0.5);
    fill("#fff8dd");
    circle(-radius * 0.06, -radius * 0.06, radius * 0.18);
  }

  pop();

  if (frameCount % 14 === 0) {
    addParticle(
      x + random(-radius, radius),
      y + random(-radius, radius),
      sparkPalette.toString(),
      1
    );
  }
}
function drawTomato(seed, baseY, amount, sway, bloomAmount) {
  const x = seed.x;
  const stemHeight = 22 + amount * min(height * 0.31, 230);
  const topY = baseY - stemHeight;

  drawStem(x, baseY, topY, sway, 7);

  for (let i = 0; i < 5; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const leafY = lerp(baseY, topY, 0.25 + i * 0.12);
    drawTomatoLeaf(x + side * (10 + i * 3), leafY, side, amount);
  }

  // 花随着结果逐步消退，果长出来时花就没了
  const flowerAmount = bloomAmount * max(0, 1 - fruitGrowth * 1.4);

  if (flowerAmount > 0.02) {
    drawGlowingFlower(x + sway, topY, flowerAmount, seed.size * 0.82, false);
  }

  if (fruitGrowth > 0.01) {
    drawTomatoFruit(x, topY, fruitGrowth, seed.size);
  }
}

function drawTomatoLeaf(x, y, side, amount) {
  if (amount < 0.12) return;

  push();
  translate(x, y);
  scale(side, 1);

  const reach = (20 + 26 * amount) * 1.0;

  // 叶轴
  stroke("#57a95f");
  strokeWeight(2);
  noFill();
  bezier(0, 0, reach * 0.3, -5 * amount, reach * 0.7, -10 * amount, reach, -15 * amount);

  // 小叶：沿叶轴两侧交错排列
  const leaflets = [
    [0.22, 1, 0.5, 12],
    [0.4, -1, -0.35, 13],
    [0.6, 1, 0.15, 14],
    [0.82, -1, -0.12, 12],
    [0.32, 1, 1.05, 10]
  ];

  for (const spec of leaflets) {
    const [t, dir, angle, len] = spec;
    const px = reach * t;
    const py = -15 * amount * t - 2 * amount;
    const s = len * amount;

    push();
    translate(px, py);
    rotate(dir > 0 ? angle : PI - angle);

    noStroke();
    fill("#64bd6d");
    ellipse(0, 0, s * 1.7, s * 0.9);

    fill("#7acb81");
    ellipse(-s * 0.12, -s * 0.1, s * 1.0, s * 0.55);

    // 叶脉
    stroke("#dff5cd");
    strokeWeight(0.9);
    line(-s * 0.7, 0, s * 0.7, 0);

    pop();
  }

  pop();
}

function drawTomatoFruit(x, y, amount, size) {
  if (amount <= 0) return;

  const base = (9 + 29 * amount) * size;

  const fruits = [
    { dx: -27, dy: 34, r: 0.92, tilt: -0.12 },
    { dx: 5, dy: 50, r: 0.8, tilt: 0.06 },
    { dx: 31, dy: 37, r: 0.72, tilt: 0.16 }
  ];

  // 结果枝
  push();
  stroke("#6fb46a");
  strokeWeight(2);
  noFill();
  beginShape();
  vertex(x, y + 6);
  vertex(x - 4, y + 18);
  vertex(x + 2, y + 26);
  endShape();
  pop();

  const deep = lerpColor(fruitPalette, color("#7a2418"), 0.34);
  const light = lerpColor(fruitPalette, color("#fff4e2"), 0.42);

  for (const fruit of fruits) {
    const fx = x + fruit.dx * size;
    const fy = y + fruit.dy * size;
    const d = base * fruit.r;

    push();
    translate(fx, fy);
    rotate(fruit.tilt);

    noStroke();

    // 果周围的光晕
    fill(red(fruitPalette), green(fruitPalette), blue(fruitPalette), 24 * amount);
    circle(0, 0, d * 2.0);

    // 果身：由深到浅的同心圆做出体积感
    for (let k = 0; k < 4; k++) {
      const t = k / 3;
      fill(lerpColor(deep, light, t));
      circle(-d * 0.05 * (1 - t), -d * 0.05 * (1 - t), d * (1 - 0.13 * k));
    }

    // 顶部高光
    fill(255, 255, 255, 130);
    ellipse(-d * 0.2, -d * 0.24, d * 0.22, d * 0.14);

    // 底部柔光反照
    fill(255, 236, 210, 60);
    ellipse(d * 0.12, d * 0.22, d * 0.2, d * 0.1);

    // 花萼
    push();
    translate(0, -d * 0.42);
    for (let j = 0; j < 5; j++) {
      push();
      rotate(TWO_PI * j / 5 + 0.3);
      noStroke();
      fill(j % 2 ? "#5f9f57" : "#79bd68");
      beginShape();
      vertex(0, 0);
      vertex(-d * 0.1, -d * 0.2);
      vertex(0, -d * 0.3);
      vertex(d * 0.1, -d * 0.2);
      endShape(CLOSE);
      pop();
    }
    fill("#7cbf6a");
    circle(0, 0, d * 0.14);
    pop();

    pop();
  }
}

function drawButterfly() {
  for (const b of butterflies) {
    const flutter = 0.62 + abs(sin(frameCount * (b.landed ? 0.09 : 0.4) + b.phase)) * 0.38;
    const s = b.scale;
    const wingMain = b.color;
    const wingSoft = lerpColor(b.color, color("#fffaf0"), 0.46);
    const wingDeep = lerpColor(b.color, color("#503c58"), 0.3);

    push();
    translate(b.x, b.y + sin(frameCount * 0.09 + b.phase) * 2);

    noStroke();

    // 翅下的柔光
    fill(red(wingMain), green(wingMain), blue(wingMain), 30);
    circle(0, 1 * s, 40 * s);

    for (const side of [-1, 1]) {
      push();
      scale(side, 1);

      // 后翅：略小、靠下
      push();
      rotate(-0.32);
      fill(wingSoft);
      stroke(wingDeep);
      strokeWeight(1);
      ellipse(7.5 * s * flutter, 6 * s, 13 * s * flutter, 11 * s);
      pop();

      // 前翅：主色、向外张开
      push();
      rotate(-0.2);
      fill(wingMain);
      stroke(wingDeep);
      strokeWeight(1);
      ellipse(10 * s * flutter, -4 * s, 20 * s * flutter, 15 * s);
      noStroke();
      fill(255, 255, 255, 110);
      ellipse(8.5 * s * flutter, -8 * s, 10 * s * flutter, 4.5 * s);
      pop();

      // 后翅斑点
      fill(wingDeep);
      circle(7 * s, 8 * s, 2.4 * s);

      pop();
    }

    // 身体
    fill("#5d4636");
    ellipse(0, 1 * s, 2.8 * s, 11 * s);
    fill("#7d6047");
    circle(0, -4.8 * s, 3.2 * s);

    stroke("#5d4636");
    strokeWeight(1);
    line(0, -5 * s, -4 * s, -11 * s);
    line(0, -5 * s, 4 * s, -11 * s);

    pop();
  }
}

function tomatoFlowerSpot() {
  if (!seeds.length) return { x: width / 2, y: height * 0.6, r: 26 };

  // 选最靠中间的那株，蝴蝶就落在它的花上
  let chosen = seeds[0];

  for (const s of seeds) {
    if (abs(s.x - width / 2) < abs(chosen.x - width / 2)) chosen = s;
  }

  const stemHeight = 22 + min(growth, 1) * min(height * 0.31, 230);

  return {
    x: chosen.x,
    y: groundY(chosen.x) - stemHeight + 4,
    r: 24 * chosen.size
  };
}

// 蝴蝶停在花边上的位置：绕花一圈排开
function butterflyRestPos(spot, slot) {
  const angle = -PI * 0.62 + (TWO_PI / MAX_BUTTERFLIES) * (slot % MAX_BUTTERFLIES);

  return {
    x: spot.x + cos(angle) * spot.r * (1.85 + (slot % 2) * 0.45),
    y: spot.y + sin(angle) * spot.r * (1.5 + (slot % 2) * 0.4)
  };
}

function spawnButterfly() {
  if (butterflies.length >= MAX_BUTTERFLIES) return false;

  const fromLeft = butterflies.length % 2 === 0;

  butterflies.push({
    x: fromLeft ? -40 : width + 40,
    y: height * random(0.16, 0.44),
    scale: random(1.15, 1.55),
    color: color(BUTTERFLY_COLORS[Math.floor(random(BUTTERFLY_COLORS.length))]),
    phase: random(TWO_PI),
    slot: butterflies.length,
    rest: 0,
    landed: false
  });

  return true;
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

    // 不用 shadowBlur（每颗粒子一次模糊，很吃 GPU），
    // 改成「外圈淡光晕 + 内圈亮芯」两层圆。
    const r = red(p.color);
    const g = green(p.color);
    const b = blue(p.color);
    const d = p.size * p.life;

    fill(r, g, b, 60 * p.life);
    circle(p.x, p.y, d * 2.6);

    fill(r, g, b, 210 * p.life);
    circle(p.x, p.y, d);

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

  if (cameraError) {
    text.textContent = "📷 " + cameraError;
    return;
  }

  if (seeds.length === 0) {
    if (!modelReady) {
      text.textContent = modelError
        ? "手部模型加载失败，打开 check.html 看原因；也可以先点击草地播种"
        : "摄像头或手部模型加载中；也可以点击草地播种。";
    } else {
      text.textContent = "🤏 捏住不放，种子会一颗颗落下";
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
    text.textContent =
      crop.type === "greens"
        ? "🖐 继续张掌，让小白菜抽薹开出小花"
        : "🖐 继续张开手掌，让花朵完全绽放";
    return;
  }

  if (crop.type === "greens" && podGrowth < 1) {
    text.textContent = "🖐 花开了，继续张掌让它结出籽荚";
    return;
  }

  if (crop.type === "tomato" && fruitGrowth < 1) {
    if (!micReady) {
      text.textContent = "请允许麦克风权限，再拍手召唤蝴蝶授粉";
    } else if (!butterflies.length) {
      text.textContent = "👏 拍手召唤蝴蝶，拍几次来几只";
    } else {
      const resting = butterflies.filter(b => b.landed).length;
      text.textContent = resting
        ? `🦋 ${butterflies.length} 只蝴蝶，${resting} 只正在授粉`
        : `🦋 ${butterflies.length} 只蝴蝶正在飞向花朵`;
    }
    return;
  }

  text.textContent = "✊ 已经结果，握拳采收";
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
