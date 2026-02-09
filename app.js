(() => {
  'use strict';

  // DOM elements
  const video = document.getElementById('video');
  const overlayCanvas = document.getElementById('overlay-canvas');
  const overlayCtx = overlayCanvas.getContext('2d');
  const flashOverlay = document.getElementById('flash-overlay');
  const startBtn = document.getElementById('start-btn');
  const stopBtn = document.getElementById('stop-btn');
  const placeholder = document.getElementById('camera-placeholder');
  const roiBox = document.getElementById('roi-box');
  const stateLabel = document.getElementById('state-label');
  const confidenceFill = document.getElementById('confidence-fill');
  const confidenceValue = document.getElementById('confidence-value');
  const redVal = document.getElementById('red-val');
  const yellowVal = document.getElementById('yellow-val');
  const greenVal = document.getElementById('green-val');
  const lightRed = document.getElementById('light-red');
  const lightYellow = document.getElementById('light-yellow');
  const lightGreen = document.getElementById('light-green');
  const sensitivityInput = document.getElementById('sensitivity');
  const historyList = document.getElementById('history-list');

  // Hidden canvas for pixel analysis
  const analysisCanvas = document.createElement('canvas');
  const analysisCtx = analysisCanvas.getContext('2d');

  // State
  let stream = null;
  let animFrameId = null;
  let currentState = 'none';
  let previousState = 'none';
  let stateHoldFrames = 0;
  const STATE_HOLD_THRESHOLD = 8; // frames before confirming state change

  // --- Camera ---

  async function startCamera() {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 640 }, height: { ideal: 480 } }
      });
      video.srcObject = stream;
      await video.play();

      placeholder.classList.add('hidden');
      roiBox.classList.add('visible');
      startBtn.disabled = true;
      stopBtn.disabled = false;
      stateLabel.textContent = 'Detecting...';
      stateLabel.className = 'state-label state-none';

      overlayCanvas.width = video.videoWidth || 640;
      overlayCanvas.height = video.videoHeight || 480;
      analysisCanvas.width = overlayCanvas.width;
      analysisCanvas.height = overlayCanvas.height;

      detect();
    } catch (err) {
      stateLabel.textContent = 'Camera access denied';
      console.error('Camera error:', err);
    }
  }

  function stopCamera() {
    if (stream) {
      stream.getTracks().forEach(t => t.stop());
      stream = null;
    }
    if (animFrameId) {
      cancelAnimationFrame(animFrameId);
      animFrameId = null;
    }
    video.srcObject = null;
    placeholder.classList.remove('hidden');
    roiBox.classList.remove('visible');
    startBtn.disabled = false;
    stopBtn.disabled = true;
    stateLabel.textContent = 'Camera stopped';
    stateLabel.className = 'state-label state-none';
    clearLights();
  }

  // --- Detection ---

  function detect() {
    analysisCtx.drawImage(video, 0, 0, analysisCanvas.width, analysisCanvas.height);

    const w = analysisCanvas.width;
    const h = analysisCanvas.height;

    // Region of interest matching the ROI box (center 30% width, 15%-75% height)
    const roiX = Math.floor(w * 0.35);
    const roiY = Math.floor(h * 0.15);
    const roiW = Math.floor(w * 0.30);
    const roiH = Math.floor(h * 0.60);

    const imageData = analysisCtx.getImageData(roiX, roiY, roiW, roiH);
    const pixels = imageData.data;

    // Sensitivity affects minimum brightness threshold
    const sensitivity = sensitivityInput.value / 100;
    const brightnessThreshold = 80 - sensitivity * 50; // 30-80 range

    let redScore = 0;
    let yellowScore = 0;
    let greenScore = 0;
    let totalBright = 0;

    for (let i = 0; i < pixels.length; i += 4) {
      const r = pixels[i];
      const g = pixels[i + 1];
      const b = pixels[i + 2];

      const brightness = (r + g + b) / 3;
      if (brightness < brightnessThreshold) continue;

      totalBright++;

      // Convert to HSL for better color detection
      const hsl = rgbToHsl(r, g, b);
      const hue = hsl[0];
      const sat = hsl[1];
      const lum = hsl[2];

      // Need minimum saturation for color detection
      if (sat < 0.15) continue;

      // Red: hue 0-15 or 345-360, bright
      if ((hue <= 15 || hue >= 345) && lum > 0.3) {
        redScore += 1 + sat;
      }
      // Yellow: hue 25-65
      else if (hue >= 25 && hue <= 65 && lum > 0.35) {
        yellowScore += 1 + sat;
      }
      // Green: hue 80-170
      else if (hue >= 80 && hue <= 170 && lum > 0.2) {
        greenScore += 1 + sat;
      }
    }

    const totalPixels = roiW * roiH;
    const redPct = (redScore / totalPixels) * 100;
    const yellowPct = (yellowScore / totalPixels) * 100;
    const greenPct = (greenScore / totalPixels) * 100;

    // Update readings
    redVal.textContent = redPct.toFixed(1);
    yellowVal.textContent = yellowPct.toFixed(1);
    greenVal.textContent = greenPct.toFixed(1);

    // Determine detected state
    const minThreshold = 0.5 * sensitivity + 0.2;
    const maxScore = Math.max(redPct, yellowPct, greenPct);
    let detectedState = 'none';
    let confidence = 0;

    if (maxScore > minThreshold) {
      if (redPct === maxScore) detectedState = 'red';
      else if (yellowPct === maxScore) detectedState = 'yellow';
      else detectedState = 'green';

      // Confidence: how dominant is the winning color
      const secondMax = [redPct, yellowPct, greenPct]
        .filter(v => v !== maxScore)
        .reduce((a, b) => Math.max(a, b), 0);
      confidence = Math.min(100, ((maxScore - secondMax) / (maxScore + 0.01)) * 100 + maxScore * 2);
    }

    // State hold: only change after consistent detection
    if (detectedState !== currentState) {
      stateHoldFrames++;
      if (stateHoldFrames >= STATE_HOLD_THRESHOLD) {
        previousState = currentState;
        currentState = detectedState;
        stateHoldFrames = 0;
        onStateChange(previousState, currentState);
      }
    } else {
      stateHoldFrames = 0;
    }

    // Update UI
    updateUI(currentState, confidence);

    // Draw overlay hints
    drawOverlay(roiX, roiY, roiW, roiH, currentState);

    animFrameId = requestAnimationFrame(detect);
  }

  // --- State change handler ---

  function onStateChange(from, to) {
    // Flash green on any state change
    triggerFlash();
    addHistoryEntry(from, to);
  }

  function triggerFlash() {
    flashOverlay.classList.remove('flash');
    // Force reflow to restart animation
    void flashOverlay.offsetWidth;
    flashOverlay.classList.add('flash');
  }

  function addHistoryEntry(from, to) {
    // Remove empty message
    const emptyMsg = historyList.querySelector('.history-empty');
    if (emptyMsg) emptyMsg.remove();

    const colorMap = {
      red: '#ef4444',
      yellow: '#eab308',
      green: '#22c55e',
      none: '#555'
    };

    const labelMap = {
      red: 'Red',
      yellow: 'Yellow',
      green: 'Green',
      none: 'No light'
    };

    const item = document.createElement('div');
    item.className = 'history-item';
    item.innerHTML = `
      <span class="history-dot" style="background:${colorMap[from]}"></span>
      ${labelMap[from]}
      <span style="color:var(--text-muted)">→</span>
      <span class="history-dot" style="background:${colorMap[to]}"></span>
      ${labelMap[to]}
      <span class="history-time">${new Date().toLocaleTimeString()}</span>
    `;

    historyList.prepend(item);

    // Keep history manageable
    while (historyList.children.length > 50) {
      historyList.lastChild.remove();
    }
  }

  // --- UI updates ---

  function updateUI(state, confidence) {
    const labels = { red: 'RED — Stop', yellow: 'YELLOW — Caution', green: 'GREEN — Go', none: 'No light detected' };
    stateLabel.textContent = labels[state] || labels.none;
    stateLabel.className = `state-label state-${state}`;

    confidenceFill.style.width = confidence + '%';
    confidenceValue.textContent = Math.round(confidence) + '%';

    clearLights();
    if (state === 'red') lightRed.classList.add('active');
    else if (state === 'yellow') lightYellow.classList.add('active');
    else if (state === 'green') lightGreen.classList.add('active');
  }

  function clearLights() {
    lightRed.classList.remove('active');
    lightYellow.classList.remove('active');
    lightGreen.classList.remove('active');
  }

  function drawOverlay(x, y, w, h, state) {
    overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);

    const colors = { red: 'rgba(239,68,68,0.25)', yellow: 'rgba(234,179,8,0.25)', green: 'rgba(34,197,94,0.25)', none: 'transparent' };

    if (state !== 'none') {
      overlayCtx.fillStyle = colors[state];
      overlayCtx.fillRect(x, y, w, h);

      overlayCtx.strokeStyle = colors[state].replace('0.25', '0.6');
      overlayCtx.lineWidth = 2;
      overlayCtx.strokeRect(x, y, w, h);
    }
  }

  // --- Helpers ---

  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    let h, s;
    const l = (max + min) / 2;

    if (max === min) {
      h = s = 0;
    } else {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      switch (max) {
        case r: h = ((g - b) / d + (g < b ? 6 : 0)) / 6; break;
        case g: h = ((b - r) / d + 2) / 6; break;
        case b: h = ((r - g) / d + 4) / 6; break;
      }
    }
    return [h * 360, s, l];
  }

  // --- Events ---

  startBtn.addEventListener('click', startCamera);
  stopBtn.addEventListener('click', stopCamera);

  // Clean up on page unload
  window.addEventListener('beforeunload', stopCamera);
})();
