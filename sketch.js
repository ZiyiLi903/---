const STAGE = {
  EMPTY: 0,
  SEED: 1,
  GROWING: 2,
  BLOOM: 3,
  POLLINATED: 4,
  READY: 5
};

const PLANTS = [
  { name: "小青菜", emoji: "🥬", type: "greens" },
  { name: "向日葵", emoji: "🌻", type: "sunflower" },
  { name: "番茄", emoji: "🍅", type: "tomato" }
];

let canvasElement;
let video;
let handpose;
let predictions = [];
let modelReady = false;
let cameraReady = false;
let started = false;
let permissionError = "";

let mic;
let micReady = false;
let micStarting = false;
let audioLevel = 0;
let audioBaseline = 0;
let clapCooldown = 0;

let plant;
let gardenPlants = [];
let pinchArmed = true;
let butterfly;
let ambientParticles = [];
let burstParticles = [];

let plantIndex = 0;
let harvests = [0, 0, 0];

let currentGesture = "none";
let gestureStartedAt = 0;
let previousGesture = "none";
let lastPinchAt = 0;
let lastHarvestAt = 0;

let smoothPalmX = 0;
let smoothPalmY = 0;
let previousPalmX = 0;
let handMotion = 0;

let hintCache = "";
let lastHintUpdate = 0;
let lastFrameTime = 0;

/* -------------------------------------------------------
   p5 初始化
------------------------------------------------------- */

function setup() {
  canvasElement = createCanvas(windowWidth, windowHeight);
  canvasElement.parent("stage");

  pixelDensity(Math.min(window.devicePixelRatio || 1, 2));
  frameRate(24);

  plant = new GardenPlant();
  butterfly = new Butterfly();

  for (let i = 0; i < 20; i++) {
    ambientParticles.push(new AmbientParticle(true));
  }

  select("#startButton").mousePressed(startGarden);
}

function draw() {
  const now = millis();
  const dt = constrain((now - lastFrameTime) / 1000, 0, 0.06);
  lastFrameTime = now;

  drawBackground();

  if (!started) return;

  const hand = getMainHand();
  const gesture = analyzeHand(hand);

  updateGestureHold(gesture.name, now);
  updateMotion(gesture, dt);
  handlePlantInput(gesture, now, dt);
  updatePlant(dt);
  detectClap(dt);

  drawAmbientParticles(dt);
  drawPlantGroup();

  butterfly.update(dt, plant);
  butterfly.display();

  drawBook();
  updateHint(gesture);
}

/* -------------------------------------------------------
   开始与设备初始化
------------------------------------------------------- */

async function startGarden() {
  if (started) return;

  const button = select("#startButton");
  const status = select("#startStatus");

  button.attribute("disabled", "");
  status.html("正在申请摄像头权限……");

  select("#landing").addClass("is-hidden");
  document.body.classList.add("is-playing");
  select("#stage").style("display", "block");

  started = true;

  try {
    await userStartAudio();
  } catch (error) {
    console.warn("音频上下文暂不可用", error);
  }

  startCameraAndModel();
  startMicrophone();
}

function startCameraAndModel() {
  if (
    !navigator.mediaDevices ||
    !navigator.mediaDevices.getUserMedia
  ) {
    permissionError = "当前环境无法访问摄像头，请使用 HTTPS 或 localhost。";
    console.error(permissionError);
    return;
  }

  try {
    video = createCapture(
      {
        video: {
          width: { ideal: 1920 },
          height: { ideal: 1080 },
          facingMode: "user"
        },
        audio: false
      },
      () => {
        if (video && video.elt && video.elt.videoWidth > 0) {
          cameraReady = true;
          console.log(
            `摄像头实际分辨率：${video.elt.videoWidth} × ${video.elt.videoHeight}`
          );
          loadHandpose();
        }
      }
    );

    video.hide();

    const videoElement = video.elt;
    videoElement.setAttribute("playsinline", "");
    videoElement.muted = true;

    const onVideoReady = () => {
      if (!videoElement || videoElement.videoWidth === 0) return;

      cameraReady = true;

      console.log(
        `摄像头实际分辨率：${videoElement.videoWidth} × ${videoElement.videoHeight}`
      );

      loadHandpose();
    };

    videoElement.addEventListener("loadedmetadata", onVideoReady);
    videoElement.addEventListener("loadeddata", onVideoReady);

    videoElement.addEventListener(
      "error",
      () => {
        permissionError = "摄像头无法启动，请检查浏览器摄像头权限。";
        console.error(permissionError);
      },
      { once: true }
    );

    // 兼容部分浏览器没有及时触发 loadedmetadata 的情况
    setTimeout(onVideoReady, 1000);
  } catch (error) {
    permissionError =
      "摄像头初始化失败，请检查浏览器权限或摄像头是否被其他程序占用。";
    console.error(permissionError, error);
  }
}

function loadHandpose() {
  if (!cameraReady || handpose || !video || !window.ml5) return;

  try {
    handpose = ml5.handpose(video.elt, () => {
      modelReady = true;
      console.log("HandPose model ready");
    });

    handpose.on("predict", results => {
      predictions = results || [];
    });
  } catch (error) {
    permissionError = "手势模型加载失败，请刷新页面后重试。";
    console.error(error);
  }
}

function startMicrophone() {
  if (micStarting || micReady) return;
  micStarting = true;

  try {
    mic = new p5.AudioIn();

    mic.start(
      () => {
        micReady = true;
        micStarting = false;
      },
      error => {
        micReady = false;
        micStarting = false;
        console.warn(
          "麦克风不可用，番茄阶段将无法通过声音授粉。",
          error
        );
      }
    );
  } catch (error) {
    micReady = false;
    micStarting = false;
    console.warn("无法初始化麦克风", error);
  }
}

/* -------------------------------------------------------
   背景与画面映射
------------------------------------------------------- */

function drawBackground() {
  background(5, 13, 14);

  if (!video || !cameraReady || !video.elt || video.elt.readyState < 2) {
    drawStageTint();
    return;
  }

  const sourceW = video.elt.videoWidth || 640;
  const sourceH = video.elt.videoHeight || 480;

  const scaleFactor = max(width / sourceW, height / sourceH);
  const drawW = sourceW * scaleFactor;
  const drawH = sourceH * scaleFactor;
  const drawX = (width - drawW) / 2;
  const drawY = (height - drawH) / 2;

  push();
  translate(width, 0);
  scale(-1, 1);
  image(video, drawX, drawY, drawW, drawH);
  pop();

  drawStageTint();
}

function drawStageTint() {
  noStroke();
  fill(3, 12, 12, 118);
  rect(0, 0, width, height);
}

function videoPointToCanvas(point) {
  const sourceW = (video && video.elt && video.elt.videoWidth) || 640;
  const sourceH = (video && video.elt && video.elt.videoHeight) || 480;

  const scaleFactor = max(width / sourceW, height / sourceH);
  const drawW = sourceW * scaleFactor;
  const drawH = sourceH * scaleFactor;
  const drawX = (width - drawW) / 2;
  const drawY = (height - drawH) / 2;

  return createVector(
    width - (drawX + point[0] * scaleFactor),
    drawY + point[1] * scaleFactor
  );
}

/* -------------------------------------------------------
   手势识别与平滑
------------------------------------------------------- */

function getMainHand() {
  return predictions && predictions.length > 0 ? predictions[0] : null;
}

function analyzeHand(hand) {
  if (!hand || !hand.landmarks || hand.landmarks.length < 21) {
    return {
      hasHand: false,
      name: "none",
      palmX: width * 0.5,
      palmY: height * 0.7,
      growthAmount: 0,
      openPalm: false
    };
  }

  const lm = hand.landmarks;
  const wrist = videoPointToCanvas(lm[0]);

  const thumbTip = videoPointToCanvas(lm[4]);
  const indexMcp = videoPointToCanvas(lm[5]);
  const middleMcp = videoPointToCanvas(lm[9]);
  const ringMcp = videoPointToCanvas(lm[13]);
  const pinkyMcp = videoPointToCanvas(lm[17]);

  const palm = createVector(
    (wrist.x + indexMcp.x + middleMcp.x + ringMcp.x + pinkyMcp.x) / 5,
    (wrist.y + indexMcp.y + middleMcp.y + ringMcp.y + pinkyMcp.y) / 5
  );

  const palmWidth = max(40, p5.Vector.dist(indexMcp, pinkyMcp));
  const pinchDistance = p5.Vector.dist(
    thumbTip,
    videoPointToCanvas(lm[8])
  );

  const pinch = pinchDistance < palmWidth * 0.48;

  const fingerPairs = [
    [8, 6],
    [12, 10],
    [16, 14],
    [20, 18]
  ];

  let extendedCount = 0;
  let curledCount = 0;

  for (const [tipIndex, jointIndex] of fingerPairs) {
    const tip = videoPointToCanvas(lm[tipIndex]);
    const joint = videoPointToCanvas(lm[jointIndex]);
    const tipToWrist = p5.Vector.dist(tip, wrist);
    const jointToWrist = p5.Vector.dist(joint, wrist);
    const tipToPalm = p5.Vector.dist(tip, palm);

    if (tipToWrist > jointToWrist * 1.1) {
      extendedCount++;
    }

    if (
      tipToPalm < palmWidth * 1.55 ||
      tipToWrist < jointToWrist * 1.03
    ) {
      curledCount++;
    }
  }

  const openPalm = extendedCount >= 3 && !pinch;
  const fist = curledCount >= 3 && extendedCount <= 1 && !pinch;

  let name = "hand";
  if (pinch) name = "pinch";
  else if (fist) name = "fist";
  else if (openPalm) name = "open";

  const lift = constrain(
    map(palm.y, height * 0.78, height * 0.2, 0, 1),
    0,
    1
  );

  return {
    hasHand: true,
    name,
    palmX: palm.x,
    palmY: palm.y,
    growthAmount: lift,
    openPalm
  };
}

function updateGestureHold(name, now) {
  if (name !== previousGesture) {
    previousGesture = name;
    gestureStartedAt = now;
  }

  currentGesture = name;
}

function gestureHeld(name, durationMs) {
  return (
    currentGesture === name &&
    millis() - gestureStartedAt >= durationMs
  );
}

function updateMotion(gesture, dt) {
  if (!gesture.hasHand) {
    handMotion = lerp(handMotion, 0, 0.08);
    return;
  }

  smoothPalmX = lerp(smoothPalmX || gesture.palmX, gesture.palmX, 0.22);
  smoothPalmY = lerp(smoothPalmY || gesture.palmY, gesture.palmY, 0.22);

  const deltaX = abs(smoothPalmX - previousPalmX);
  const speed = dt > 0 ? deltaX / max(dt, 0.016) : 0;

  handMotion = lerp(handMotion, constrain(speed / 420, 0, 1), 0.16);
  previousPalmX = smoothPalmX;
}

/* -------------------------------------------------------
   种植状态机
------------------------------------------------------- */

function handlePlantInput(gesture, now, dt) {
  if (plantIndex >= PLANTS.length) return;

  if (gesture.name !== "pinch") {
    pinchArmed = true;
  }

  const canSow =
    plant.stage === STAGE.EMPTY ||
    plant.stage === STAGE.SEED;

  if (
    canSow &&
    gardenPlants.length < 7 &&
    pinchArmed &&
    gestureHeld("pinch", 180) &&
    now - lastPinchAt > 350
  ) {
    const seedX = gesture.hasHand
      ? constrain(smoothPalmX, width * 0.12, width * 0.88)
      : width * 0.5;

    if (plant.stage === STAGE.EMPTY) {
      plant.seedAt(seedX);
      gardenPlants = [plant];
    } else {
      const newPlant = new GardenPlant();
      newPlant.seedAt(seedX);
      newPlant.growth = plant.growth;
      gardenPlants.push(newPlant);
    }

    pinchArmed = false;
    lastPinchAt = now;

    burst(seedX, plant.baseY, [190, 255, 190], 10);
    return;
  }

  if (plant.stage === STAGE.SEED || plant.stage === STAGE.GROWING) {
    const handIsHigh =
      gesture.hasHand &&
      gesture.palmY < height * 0.82;

    if (gesture.openPalm && handIsHigh) {
      plant.stage = STAGE.GROWING;

      const lift = gesture.growthAmount;
      let growthSpeed = 0.11 + lift * 0.25;

      if (PLANTS[plantIndex].type === "sunflower") {
        growthSpeed *= 0.42 + handMotion * 1.25;

        plant.targetLean = constrain(
          (smoothPalmX - width * 0.5) / (width * 0.5),
          -1,
          1
        );
      }

      plant.growth = min(1, plant.growth + growthSpeed * dt);

      if (plant.growth >= 0.98 && gestureHeld("open", 500)) {
        plant.stage = STAGE.BLOOM;
        plant.bloom = 0;
        burst(plant.flowerX(), plant.flowerY(), [255, 220, 240], 20);
      }
    }
  }

  if (
    plant.stage === STAGE.BLOOM &&
    PLANTS[plantIndex].type !== "tomato" &&
    plant.bloom > 0.88
  ) {
    plant.stage = STAGE.READY;
  }

  if (
    plant.stage === STAGE.POLLINATED &&
    plant.fruit > 0.88
  ) {
    plant.stage = STAGE.READY;
  }

  if (
    plant.stage === STAGE.READY &&
    gestureHeld("fist", 350) &&
    now - lastHarvestAt > 900
  ) {
    harvestPlant();
    lastHarvestAt = now;
  }
}

function updatePlant(dt) {
  plant.update(dt);

  if (
    PLANTS[plantIndex] &&
    PLANTS[plantIndex].type === "sunflower" &&
    plant.stage >= STAGE.GROWING
  ) {
    plant.lean = lerp(plant.lean, plant.targetLean, 0.035);
  }
}

function detectClap(dt) {
  clapCooldown = max(0, clapCooldown - dt * 1000);

  if (!mic || !micReady) return;

  const level = mic.getLevel();
  audioLevel = lerp(audioLevel, level, 0.35);

  audioBaseline = lerp(
    audioBaseline,
    level < audioBaseline + 0.025 ? level : audioBaseline,
    level < audioBaseline + 0.025 ? 0.035 : 0.008
  );

  const isClap =
    level > max(0.13, audioBaseline + 0.075) &&
    clapCooldown <= 0;

  if (isClap && plant.stage === STAGE.BLOOM) {
    plant.stage = STAGE.POLLINATED;
    butterfly.summon(plant.flowerX(), plant.flowerY());
    burst(plant.flowerX(), plant.flowerY(), [255, 238, 170], 20);
    clapCooldown = 1100;
  }
}

function harvestPlant() {
  if (!PLANTS[plantIndex]) return;

  harvests[plantIndex]++;
  burst(plant.flowerX(), plant.flowerY(), [255, 155, 100], 24);

  gardenPlants = [];
  pinchArmed = true;
  plantIndex++;

  if (plantIndex < PLANTS.length) {
    plant.reset();
  } else {
    plant.stage = STAGE.READY;
  }

  butterfly.reset();
}

function restartGarden() {
  plantIndex = 0;
  harvests = [0, 0, 0];
  gardenPlants = [];
  pinchArmed = true;
  plant.reset();
  butterfly.reset();
  burstParticles.length = 0;
}

/* -------------------------------------------------------
   植物绘制
------------------------------------------------------- */

function drawPlantGroup() {
  if (plantIndex >= PLANTS.length) {
    drawCompleteGlow();
    return;
  }

  if (gardenPlants.length === 0) {
    plant.display();
    return;
  }

  for (const sprout of gardenPlants) {
    sprout.stage = plant.stage;
    sprout.growth = plant.growth;
    sprout.bloom = plant.bloom;
    sprout.fruit = plant.fruit;
    sprout.lean = plant.lean;
    sprout.targetLean = plant.targetLean;

    sprout.sway = sin(millis() * 0.0015 + sprout.seed) * 5;
    sprout.display();
  }
}

class GardenPlant {
  constructor() {
    this.reset();
  }

  reset() {
    this.stage = STAGE.EMPTY;
    this.baseX = width * 0.5;
    this.baseY = height * 0.83;
    this.growth = 0;
    this.bloom = 0;
    this.fruit = 0;
    this.lean = 0;
    this.targetLean = 0;
    this.seed = random(1000);
    this.sway = 0;
  }

  seedAt(x) {
    this.stage = STAGE.SEED;
    this.baseX = constrain(x, width * 0.12, width * 0.88);
    this.baseY = height * 0.83;
    this.growth = 0.02;
    this.bloom = 0;
    this.fruit = 0;
  }

  update(dt) {
    this.sway = sin(millis() * 0.0015 + this.seed) * 5;

    if (this.stage === STAGE.BLOOM) {
      this.bloom = min(1, this.bloom + dt * 0.8);
    }

    if (this.stage === STAGE.POLLINATED) {
      this.bloom = max(0, this.bloom - dt * 0.35);
      this.fruit = min(1, this.fruit + dt * 0.8);
    }

    if (this.stage === STAGE.READY && this.bloom < 0.9) {
      this.bloom = min(1, this.bloom + dt * 0.6);
    }
  }

  stemHeight() {
    return lerp(18, min(height * 0.42, 310), easeOutCubic(this.growth));
  }

  flowerX() {
    return this.baseX + this.sway + this.lean * 40 * this.growth;
  }

  flowerY() {
    return this.baseY - this.stemHeight();
  }

  display() {
    if (plantIndex >= PLANTS.length || this.stage === STAGE.EMPTY) return;

    const type = PLANTS[plantIndex].type;

    if (this.growth < 0.13) {
      this.drawSeed();
    }

    if (this.growth > 0.025) {
      this.drawStem(type);
      this.drawLeaves(type);
    }

    if (
      this.bloom > 0.01 ||
      this.stage === STAGE.BLOOM ||
      this.stage === STAGE.READY
    ) {
      this.drawFlower(type);
    }

    if (this.fruit > 0.01 || this.stage === STAGE.POLLINATED) {
      this.drawFruit();
    }
  }

  drawSeed() {
    const alpha = map(this.growth, 0, 0.13, 220, 0, true);
    noStroke();
    fill(255, 208, 128, alpha);
    ellipse(this.baseX, this.baseY, 14, 20);
  }

  drawStem(type) {
    const x = this.baseX;
    const y = this.baseY;
    const topX = this.flowerX();
    const topY = this.flowerY();
    const stemHeight = this.stemHeight();

    noFill();
    stroke(88, 229, 150, 180);
    strokeWeight(type === "greens" ? 8 : 6);
    bezier(
      x, y,
      x - 28, y - stemHeight * 0.38,
      x + 24 + this.lean * 22, y - stemHeight * 0.72,
      topX, topY
    );

    stroke(193, 255, 215, 100);
    strokeWeight(2);
    bezier(
      x, y,
      x - 28, y - stemHeight * 0.38,
      x + 24 + this.lean * 22, y - stemHeight * 0.72,
      topX, topY
    );
  }

  drawLeaves(type) {
    const leafCount = type === "greens" ? 5 : 3;
    const maxLength = type === "greens" ? 78 : 58;

    for (let i = 0; i < leafCount; i++) {
      const t = 0.28 + i * (0.42 / max(1, leafCount - 1));
      if (this.growth < t * 0.7) continue;

      const x = lerp(this.baseX, this.flowerX(), t);
      const y = lerp(this.baseY, this.flowerY(), t);
      const side = i % 2 === 0 ? -1 : 1;
      const length =
        maxLength * constrain((this.growth - t * 0.55) * 2.4, 0, 1);

      push();
      translate(x, y);
      rotate(side * -0.55 + this.sway * 0.008);

      noStroke();
      fill(
        type === "greens"
          ? color(91, 214, 132, 190)
          : color(76, 204, 131, 175)
      );
      ellipse(
        side * length * 0.45,
        -length * 0.17,
        length,
        length * 0.36
      );

      stroke(205, 255, 220, 100);
      strokeWeight(1);
      line(0, 0, side * length * 0.85, -length * 0.16);
      pop();
    }
  }

  drawFlower(type) {
    const x = this.flowerX();
    const y = this.flowerY();

    const amount =
      type === "tomato" && this.stage === STAGE.POLLINATED
        ? 1 - this.fruit
        : this.bloom;

    const open = constrain(amount, 0, 1);
    if (open <= 0.01) return;

    push();
    translate(x, y);

    const petalColor =
      type === "sunflower"
        ? [255, 206, 91]
        : type === "tomato"
          ? [255, 240, 231]
          : [255, 218, 239];

    noStroke();
    fill(petalColor[0], petalColor[1], petalColor[2], 38);
    ellipse(0, 0, 76 * open, 76 * open);

    const petalCount = type === "sunflower" ? 12 : 7;
    const petalLength = type === "sunflower" ? 27 : 22;
    const petalWidth = type === "sunflower" ? 12 : 16;

    for (let i = 0; i < petalCount; i++) {
      const angle = TWO_PI * i / petalCount;
      push();
      rotate(angle);
      fill(petalColor[0], petalColor[1], petalColor[2], 225);
      ellipse(
        0,
        -petalLength * 0.52 * open,
        petalWidth * open,
        petalLength * open
      );
      pop();
    }

    fill(type === "sunflower" ? color(111, 71, 34) : color(255, 239, 177));
    ellipse(0, 0, 19 * open, 19 * open);
    pop();
  }

  drawFruit() {
    const amount = constrain(this.fruit, 0, 1);
    const x = this.flowerX();
    const y = this.flowerY() + 12;

    noStroke();
    fill(236, 70, 61, 240);
    ellipse(x, y, 48 * amount, 46 * amount);

    fill(255, 151, 104, 150);
    ellipse(
      x - 10 * amount,
      y - 9 * amount,
      14 * amount,
      10 * amount
    );

    fill(87, 205, 111, 230);
    for (let i = 0; i < 5; i++) {
      push();
      translate(x, y - 18 * amount);
      rotate(TWO_PI * i / 5);
      triangle(
        0, -6 * amount,
        -4 * amount, 5 * amount,
        4 * amount, 5 * amount
      );
      pop();
    }
  }
}

/* -------------------------------------------------------
   蝴蝶
------------------------------------------------------- */

class Butterfly {
  constructor() {
    this.reset();
  }

  reset() {
    this.active = false;
    this.x = -40;
    this.y = height * 0.35;
    this.targetX = width * 0.5;
    this.targetY = height * 0.4;
    this.life = 0;
    this.seed = random(1000);
  }

  summon(x, y) {
    this.active = true;
    this.x = random() < 0.5 ? -35 : width + 35;
    this.y = random(height * 0.2, height * 0.55);
    this.targetX = x;
    this.targetY = y - 20;
    this.life = 0;
  }

  update(dt, targetPlant) {
    if (!this.active) return;

    this.life += dt;
    this.targetX = lerp(this.targetX, targetPlant.flowerX(), 0.04);
    this.targetY = lerp(this.targetY, targetPlant.flowerY() - 20, 0.04);

    const wobble = sin(millis() * 0.002 + this.seed) * 2;
    this.x = lerp(this.x, this.targetX, 0.025);
    this.y = lerp(this.y, this.targetY, 0.025) + wobble * dt * 8;
  }

  display() {
    if (!this.active) return;

    const flap = sin(millis() * 0.018) * 4;
    noStroke();

    fill(255, 226, 164, 190);
    ellipse(this.x - 6, this.y - 2, 15, 10 + flap);
    ellipse(this.x + 6, this.y - 2, 15, 10 - flap);

    fill(70, 53, 44, 190);
    ellipse(this.x, this.y, 3, 14);
  }
}

/* -------------------------------------------------------
   粒子
------------------------------------------------------- */

class AmbientParticle {
  constructor(randomY = false) {
    this.reset(randomY);
  }

  reset(randomY = false) {
    this.x = random(width);
    this.y = randomY ? random(height) : height + random(10, 60);
    this.vx = random(-0.12, 0.12);
    this.vy = random(-0.48, -0.12);
    this.size = random(1.3, 3);
    this.alpha = random(55, 130);
    this.warm = random() > 0.5;
    this.seed = random(1000);
  }

  update(dt) {
    this.x +=
      (this.vx + sin(millis() * 0.001 + this.seed) * 0.06) *
      dt * 30;
    this.y += this.vy * dt * 30;

    if (this.y < -10) this.reset(false);
  }

  display() {
    noStroke();

    if (this.warm) {
      fill(255, 222, 145, this.alpha);
    } else {
      fill(219, 255, 238, this.alpha);
    }

    ellipse(this.x, this.y, this.size, this.size);
  }
}

class BurstParticle {
  constructor(x, y, rgb) {
    this.x = x;
    this.y = y;

    const angle = random(TWO_PI);
    const speed = random(25, 115);

    this.vx = cos(angle) * speed;
    this.vy = sin(angle) * speed;
    this.life = 1;
    this.size = random(2, 4);
    this.rgb = rgb;
  }

  update(dt) {
    this.x += this.vx * dt;
    this.y += this.vy * dt;
    this.vx *= 0.96;
    this.vy *= 0.96;
    this.vy -= 8 * dt;
    this.life -= dt * 1.15;
  }

  display() {
    noStroke();
    fill(
      this.rgb[0],
      this.rgb[1],
      this.rgb[2],
      190 * this.life
    );
    ellipse(this.x, this.y, this.size, this.size);
  }
}

function burst(x, y, rgb, count = 20) {
  for (let i = 0; i < count; i++) {
    burstParticles.push(new BurstParticle(x, y, rgb));
  }

  if (burstParticles.length > 100) {
    burstParticles.splice(0, burstParticles.length - 100);
  }
}

function drawAmbientParticles(dt) {
  for (const particle of ambientParticles) {
    particle.update(dt);
    particle.display();
  }

  for (let i = burstParticles.length - 1; i >= 0; i--) {
    const particle = burstParticles[i];
    particle.update(dt);
    particle.display();

    if (particle.life <= 0) {
      burstParticles.splice(i, 1);
    }
  }
}

/* -------------------------------------------------------
   提示与图鉴
------------------------------------------------------- */

function updateHint(gesture) {
  const now = millis();
  if (now - lastHintUpdate < 160) return;
  lastHintUpdate = now;

  let title = "掌上菜园";
  let line = "";
  let small = "";

  if (permissionError) {
    line = permissionError;
    small = "请确认浏览器权限，并通过 HTTPS 或 localhost 打开页面。";
  } else if (!cameraReady) {
    line = "正在等待摄像头画面……";
    small = "请在浏览器弹窗中允许摄像头权限。";
  } else if (!modelReady) {
    line = "正在加载手势识别模型……";
    small = "第一次加载可能需要稍等片刻。";
  } else if (plantIndex >= PLANTS.length) {
    title = "菜园完成";
    line = "三种植物都已收获，感谢你照料这座小菜园。";
    small =
      `图鉴：小青菜 ${harvests[0]} · 向日葵 ${harvests[1]} · 番茄 ${harvests[2]}`;
  } else {
    const current = PLANTS[plantIndex];
    title = `${current.emoji} 第 ${plantIndex + 1} 阶段 · ${current.name}`;

    if (plant.stage === STAGE.EMPTY) {
      line = "🤏 捏合一次播下一颗种子，松开后可以继续播";
      small = getHandStatus(gesture);
    } else if (
      plant.stage === STAGE.SEED ||
      plant.stage === STAGE.GROWING
    ) {
      const percent = floor(plant.growth * 100);
      line =
        `已播种 ${gardenPlants.length} 颗 · 张开手掌并抬高，统一生长 ${percent}%`;

      if (gardenPlants.length >= 7) {
        small = "这一批已达到播种数量上限，张开手掌开始生长。";
      } else if (current.type === "sunflower") {
        small =
          "继续捏合可以在不同位置播种；左右移动手掌可引导向日葵。";
      } else {
        small =
          "继续捏合可以在不同位置播种；完成后张开手掌开始生长。";
      }
    } else if (
      plant.stage === STAGE.BLOOM &&
      current.type === "tomato"
    ) {
      line = "👏 轻轻拍一下手，邀请蝴蝶为番茄授粉";
      small = micReady
        ? "如果没有反应，可以稍微靠近麦克风拍手。"
        : "麦克风不可用：请检查浏览器麦克风权限。";
    } else if (plant.stage === STAGE.BLOOM) {
      line = "这一批植物正在绽放……";
      small = "稍等片刻，花朵绽放后握拳即可收获。";
    } else if (plant.stage === STAGE.POLLINATED) {
      line = "蝴蝶正在授粉，番茄慢慢成熟……";
      small = "授粉完成后，握拳收获这一批番茄。";
    } else if (plant.stage === STAGE.READY) {
      line = "✊ 完全握拳，收获这一批成熟的植物";
      small = "收获后，可以开始种植下一种植物。";
    }
  }

  setHint(title, line, small);
}

function getHandStatus(gesture) {
  if (!gesture.hasHand) {
    return "请把手放入画面中央，并尽量露出完整手掌。";
  }

  const labels = {
    pinch: "已识别到捏合手势。",
    open: "已识别到张开的手掌。",
    fist: "已识别到握拳。",
    hand: "已识别到手掌。",
    none: "请把手放入画面中央。"
  };

  return labels[gesture.name] || "慢慢做出手势，让植物感受到你的动作。";
}

function setHint(title, line, small) {
  const key = `${title}|${line}|${small}`;
  if (key === hintCache) return;

  hintCache = key;
  select("#hintTitle").html(title);
  select("#hintLine").html(line);
  select("#hintSmall").html(small);
}

function drawBook() {
  if (!started) return;

  push();
  noStroke();
  fill(235, 255, 242, 190);
  textAlign(RIGHT, TOP);
  textSize(width < 600 ? 12 : 14);

  const bookText =
    `菜园图鉴　🥬 ${harvests[0]}　🌻 ${harvests[1]}　🍅 ${harvests[2]}`;

  text(bookText, width - 16, 16);
  pop();

  if (plantIndex >= PLANTS.length) {
    push();
    noStroke();
    fill(220, 255, 230, 90);
    textAlign(CENTER, BOTTOM);
    textSize(12);
    text("轻触画面，重新开始", width / 2, height - 115);
    pop();
  }
}

function drawCompleteGlow() {
  const pulse = 1 + sin(millis() * 0.002) * 0.05;

  noStroke();
  fill(180, 255, 205, 110);
  ellipse(width * 0.5, height * 0.44, 100 * pulse, 100 * pulse);
}

/* -------------------------------------------------------
   工具与事件
------------------------------------------------------- */

function easeOutCubic(x) {
  x = constrain(x, 0, 1);
  return 1 - pow(1 - x, 3);
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);

  if (plant) {
    plant.baseY = height * 0.83;

    if (plant.stage === STAGE.EMPTY) {
      plant.baseX = width * 0.5;
    }
  }

  for (const sprout of gardenPlants) {
    sprout.baseY = height * 0.83;
    sprout.baseX = constrain(
      sprout.baseX,
      width * 0.12,
      width * 0.88
    );
  }
}

function mousePressed() {
  if (started && plantIndex >= PLANTS.length) {
    restartGarden();
  }
}

function touchStarted() {
  if (started && plantIndex >= PLANTS.length) {
    restartGarden();
  }

  return true;
}