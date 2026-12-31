"use client";

import React, { useRef, useState, useEffect, useCallback } from "react";

interface FilterPreset {
  id: string;
  name: string;
  sharpness: number;
  brightness: number;
  contrast: number;
  saturation: number;
  warmth: number;
  tint: number;
  vignette: number;
  isCustom?: boolean;
}

const DEFAULT_PRESETS: FilterPreset[] = [
  {
    id: "hd-clean",
    name: "HD Clean",
    sharpness: 0.45,
    brightness: 1.05,
    contrast: 1.12,
    saturation: 1.08,
    warmth: 0.0,
    tint: 0.0,
    vignette: 0.0,
  },
  {
    id: "natural",
    name: "Natural",
    sharpness: 0.0,
    brightness: 1.0,
    contrast: 1.0,
    saturation: 1.0,
    warmth: 0.0,
    tint: 0.0,
    vignette: 0.0,
  },
  {
    id: "vivid-pop",
    name: "Vivid Pop",
    sharpness: 0.55,
    brightness: 1.08,
    contrast: 1.2,
    saturation: 1.32,
    warmth: 0.06,
    tint: 0.0,
    vignette: 0.12,
  },
  {
    id: "golden-glow",
    name: "Golden Glow",
    sharpness: 0.35,
    brightness: 1.07,
    contrast: 1.1,
    saturation: 1.18,
    warmth: 0.22,
    tint: 0.04,
    vignette: 0.18,
  },
  {
    id: "cool-cinema",
    name: "Cool Cinema",
    sharpness: 0.5,
    brightness: 1.02,
    contrast: 1.24,
    saturation: 0.92,
    warmth: -0.2,
    tint: 0.05,
    vignette: 0.25,
  },
  {
    id: "noir-bw",
    name: "Noir B&W",
    sharpness: 0.65,
    brightness: 1.06,
    contrast: 1.35,
    saturation: 0.0,
    warmth: 0.0,
    tint: 0.0,
    vignette: 0.3,
  },
];

// Vertex Shader for full-screen quad
const VERTEX_SHADER_SRC = `
  attribute vec2 a_position;
  attribute vec2 a_texCoord;
  varying vec2 v_texCoord;
  void main() {
    gl_Position = vec4(a_position, 0.0, 1.0);
    v_texCoord = a_texCoord;
  }
`;

// Fragment Shader: Edge Sharpening + Brightness, Contrast, Saturation, Warmth, Tint & Vignette
const FRAGMENT_SHADER_SRC = `
  precision mediump float;
  uniform sampler2D u_image;
  uniform vec2 u_resolution;
  uniform float u_sharpness;
  uniform float u_brightness;
  uniform float u_contrast;
  uniform float u_saturation;
  uniform float u_warmth;
  uniform float u_tint;
  uniform float u_vignette;
  varying vec2 v_texCoord;

  void main() {
    vec2 step = 1.0 / u_resolution;

    // Sample center and 4 neighbors for edge sharpening
    vec3 center = texture2D(u_image, v_texCoord).rgb;
    vec3 top    = texture2D(u_image, v_texCoord + vec2(0.0, -step.y)).rgb;
    vec3 bottom = texture2D(u_image, v_texCoord + vec2(0.0,  step.y)).rgb;
    vec3 left   = texture2D(u_image, v_texCoord + vec2(-step.x, 0.0)).rgb;
    vec3 right  = texture2D(u_image, v_texCoord + vec2( step.x, 0.0)).rgb;

    vec3 color = center * (1.0 + 4.0 * u_sharpness)
                 - (top + bottom + left + right) * u_sharpness;

    // Brightness & Contrast
    color = color * u_brightness;
    color = (color - 0.5) * u_contrast + 0.5;

    // Warmth (Red vs Blue shift) & Tint (Green vs Magenta shift)
    color.r += u_warmth * 0.25;
    color.b -= u_warmth * 0.25;
    color.g += u_tint * 0.2;

    // Saturation
    float luminance = dot(color, vec3(0.299, 0.587, 0.114));
    color = mix(vec3(luminance), color, u_saturation);

    // Vignette
    if (u_vignette > 0.001) {
      vec2 dist = v_texCoord - vec2(0.5, 0.5);
      float vig = smoothstep(0.85, 0.25, length(dist) * (0.9 + u_vignette * 0.9));
      color *= mix(1.0, vig, u_vignette);
    }

    gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
  }
`;

export default function ClearCamPro() {
  const rawVideoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const glContextRef = useRef<{
    gl: WebGLRenderingContext;
    program: WebGLProgram;
    texture: WebGLTexture;
    uResolution: WebGLUniformLocation | null;
    uSharpness: WebGLUniformLocation | null;
    uBrightness: WebGLUniformLocation | null;
    uContrast: WebGLUniformLocation | null;
    uSaturation: WebGLUniformLocation | null;
    uWarmth: WebGLUniformLocation | null;
    uTint: WebGLUniformLocation | null;
    uVignette: WebGLUniformLocation | null;
  } | null>(null);

  const [stream, setStream] = useState<MediaStream | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [noiseCancel, setNoiseCancel] = useState(true);
  const [showCreator, setShowCreator] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [hasTorch, setHasTorch] = useState(false);
  const [flashEffect, setFlashEffect] = useState(false);

  // Storage / Folder Selection State
  const [saveDirHandle, setSaveDirHandle] = useState<any>(null);
  const [saveFolderName, setSaveFolderName] = useState<string>("Default Downloads");
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Zoom state
  const [zoom, setZoom] = useState(1);
  const [zoomRange, setZoomRange] = useState<{ min: number; max: number; step: number } | null>(null);

  // Filters & Custom Filter Builder State
  const [presets, setPresets] = useState<FilterPreset[]>(DEFAULT_PRESETS);
  const [activePresetId, setActivePresetId] = useState<string>("hd-clean");
  const [customFilterName, setCustomFilterName] = useState<string>("");

  const [sharpness, setSharpness] = useState(0.45);
  const [brightness, setBrightness] = useState(1.05);
  const [contrast, setContrast] = useState(1.12);
  const [saturation, setSaturation] = useState(1.08);
  const [warmth, setWarmth] = useState(0.0);
  const [tint, setTint] = useState(0.0);
  const [vignette, setVignette] = useState(0.0);

  const [facingMode, setFacingMode] = useState<"user" | "environment">("environment");
  const [capturedMedia, setCapturedMedia] = useState<{
    url: string;
    blob: Blob;
    type: "video" | "photo";
    filename: string;
  } | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3000);
  };

  // Load saved custom filters from localStorage on mount
  useEffect(() => {
    try {
      const saved = localStorage.getItem("clearcam_custom_filters");
      if (saved) {
        const parsed: FilterPreset[] = JSON.parse(saved);
        setPresets([...DEFAULT_PRESETS, ...parsed]);
      }
    } catch (err) {
      console.error("Failed to load custom filters:", err);
    }
  }, []);

  // Apply a filter preset
  const applyPreset = (preset: FilterPreset) => {
    setActivePresetId(preset.id);
    setSharpness(preset.sharpness);
    setBrightness(preset.brightness);
    setContrast(preset.contrast);
    setSaturation(preset.saturation);
    setWarmth(preset.warmth);
    setTint(preset.tint);
    setVignette(preset.vignette);
  };

  // Save current slider values as a new custom filter
  const handleSaveCustomFilter = () => {
    const trimmed = customFilterName.trim();
    if (!trimmed) {
      showToast("Enter a filter name first");
      return;
    }

    const newPreset: FilterPreset = {
      id: `custom-${Date.now()}`,
      name: trimmed,
      sharpness,
      brightness,
      contrast,
      saturation,
      warmth,
      tint,
      vignette,
      isCustom: true,
    };

    const updatedAll = [...presets, newPreset];
    setPresets(updatedAll);
    setActivePresetId(newPreset.id);
    setCustomFilterName("");

    const customOnly = updatedAll.filter((p) => p.isCustom);
    localStorage.setItem("clearcam_custom_filters", JSON.stringify(customOnly));
    showToast(`Saved filter "${trimmed}"!`);
  };

  // Delete a custom filter
  const handleDeleteCustomFilter = (id: string) => {
    const updatedAll = presets.filter((p) => p.id !== id);
    setPresets(updatedAll);
    const customOnly = updatedAll.filter((p) => p.isCustom);
    localStorage.setItem("clearcam_custom_filters", JSON.stringify(customOnly));

    if (activePresetId === id) {
      applyPreset(DEFAULT_PRESETS[0]);
    }
    showToast("Filter deleted");
  };

  // Choose Internal Storage or SD Card Folder
  const handleChooseFolder = async () => {
    try {
      if ("showDirectoryPicker" in window) {
        const dirHandle = await (window as any).showDirectoryPicker({
          mode: "readwrite",
        });
        setSaveDirHandle(dirHandle);
        setSaveFolderName(dirHandle.name || "Custom Folder");
        showToast(`Folder set: ${dirHandle.name}`);
      } else {
        alert(
          "To pick Internal Storage or SD Card on Android Chrome:\n\n" +
            "1. Tap the 3 dots (⋮) at top-right of Chrome.\n" +
            "2. Go to Settings -> Downloads.\n" +
            "3. Tap 'Download location' and choose SD Card or Internal Storage.\n" +
            "4. Turn ON 'Ask where to save files' to pick a folder every time."
        );
      }
    } catch (err: any) {
      if (err?.name !== "AbortError") {
        console.error("Folder picker error:", err);
      }
    }
  };

  // Save media to chosen Internal/SD folder or standard download
  const handleSaveMedia = async () => {
    if (!capturedMedia) return;

    try {
      if (saveDirHandle) {
        const fileHandle = await saveDirHandle.getFileHandle(capturedMedia.filename, {
          create: true,
        });
        const writable = await fileHandle.createWritable();
        await writable.write(capturedMedia.blob);
        await writable.close();
        showToast(`Saved to ${saveFolderName}!`);
        return;
      }

      if ("showSaveFilePicker" in window) {
        const isPhoto = capturedMedia.type === "photo";
        const fileHandle = await (window as any).showSaveFilePicker({
          suggestedName: capturedMedia.filename,
          types: [
            {
              description: isPhoto ? "JPEG Image" : "Video File",
              accept: isPhoto
                ? { "image/jpeg": [".jpg"] }
                : { "video/webm": [".webm"], "video/mp4": [".mp4"] },
            },
          ],
        });
        const writable = await fileHandle.createWritable();
        await writable.write(capturedMedia.blob);
        await writable.close();
        showToast("Saved successfully!");
        return;
      }
    } catch (err: any) {
      if (err?.name === "AbortError") return;
    }

    const a = document.createElement("a");
    a.href = capturedMedia.url;
    a.download = capturedMedia.filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    showToast("Downloading...");
  };

  // Initialize WebGL pipeline
  const initWebGL = useCallback((canvas: HTMLCanvasElement) => {
    const gl = canvas.getContext("webgl", { preserveDrawingBuffer: true });
    if (!gl) return null;

    const compileShader = (type: number, source: string) => {
      const shader = gl.createShader(type);
      if (!shader) return null;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        gl.deleteShader(shader);
        return null;
      }
      return shader;
    };

    const vs = compileShader(gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
    const fs = compileShader(gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
    if (!vs || !fs) return null;

    const program = gl.createProgram();
    if (!program) return null;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.useProgram(program);

    const positionBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );

    const posLoc = gl.getAttribLocation(program, "a_position");
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    const texCoordBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, texCoordBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 0]),
      gl.STATIC_DRAW
    );

    const texLoc = gl.getAttribLocation(program, "a_texCoord");
    gl.enableVertexAttribArray(texLoc);
    gl.vertexAttribPointer(texLoc, 2, gl.FLOAT, false, 0, 0);

    const texture = gl.createTexture();
    if (!texture) return null;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    return {
      gl,
      program,
      texture,
      uResolution: gl.getUniformLocation(program, "u_resolution"),
      uSharpness: gl.getUniformLocation(program, "u_sharpness"),
      uBrightness: gl.getUniformLocation(program, "u_brightness"),
      uContrast: gl.getUniformLocation(program, "u_contrast"),
      uSaturation: gl.getUniformLocation(program, "u_saturation"),
      uWarmth: gl.getUniformLocation(program, "u_warmth"),
      uTint: gl.getUniformLocation(program, "u_tint"),
      uVignette: gl.getUniformLocation(program, "u_vignette"),
    };
  }, []);

  // Start Camera & Noise-Cancelling Microphone
  const startCamera = async () => {
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
    }
    setTorchOn(false);
    setZoom(1);

    try {
      const mediaStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode,
          width: { ideal: 1920, min: 1280 },
          height: { ideal: 1080, min: 720 },
          frameRate: { ideal: 30 },
        },
        audio: {
          noiseSuppression: noiseCancel,
          echoCancellation: noiseCancel,
          autoGainControl: true,
        },
      });

      const videoTrack = mediaStream.getVideoTracks()[0];
      const capabilities = (videoTrack.getCapabilities?.() || {}) as any;

      setHasTorch(Boolean(capabilities.torch));

      if (capabilities.zoom) {
        setZoomRange({
          min: capabilities.zoom.min || 1,
          max: Math.min(capabilities.zoom.max || 4, 8),
          step: capabilities.zoom.step || 0.1,
        });
      } else {
        setZoomRange({ min: 1, max: 4, step: 0.1 });
      }

      if (capabilities.focusMode?.includes("continuous")) {
        await videoTrack.applyConstraints({
          advanced: [{ focusMode: "continuous" } as any],
        });
      }

      setStream(mediaStream);
      if (rawVideoRef.current) {
        rawVideoRef.current.srcObject = mediaStream;
        await rawVideoRef.current.play();
      }
    } catch (err) {
      console.error("Camera access error:", err);
      alert("Please allow camera and microphone permissions in your browser.");
    }
  };

  useEffect(() => {
    startCamera();
    return () => {
      stream?.getTracks().forEach((t) => t.stop());
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    };
  }, [facingMode, noiseCancel]);

  const handleZoomChange = async (newZoom: number) => {
    setZoom(newZoom);
    if (!stream) return;
    const videoTrack = stream.getVideoTracks()[0];
    const capabilities = (videoTrack.getCapabilities?.() || {}) as any;
    if (capabilities.zoom) {
      try {
        await videoTrack.applyConstraints({
          advanced: [{ zoom: newZoom } as any],
        });
      } catch (err) {
        console.error("Hardware zoom failed:", err);
      }
    }
  };

  const toggleTorch = async () => {
    if (!stream || !hasTorch) return;
    const videoTrack = stream.getVideoTracks()[0];
    const nextState = !torchOn;
    try {
      await videoTrack.applyConstraints({
        advanced: [{ torch: nextState } as any],
      });
      setTorchOn(nextState);
    } catch (err) {
      console.error("Torch toggle failed:", err);
    }
  };

  // WebGL Render Loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!glContextRef.current) {
      glContextRef.current = initWebGL(canvas);
    }

    const render = () => {
      const video = rawVideoRef.current;
      const ctxObj = glContextRef.current;

      if (video && canvas && ctxObj && video.readyState >= 2) {
        const {
          gl,
          texture,
          uResolution,
          uSharpness,
          uBrightness,
          uContrast,
          uSaturation,
          uWarmth,
          uTint,
          uVignette,
        } = ctxObj;

        if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          gl.viewport(0, 0, canvas.width, canvas.height);
        }

        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);

        gl.uniform2f(uResolution, canvas.width, canvas.height);
        gl.uniform1f(uSharpness, sharpness);
        gl.uniform1f(uBrightness, brightness);
        gl.uniform1f(uContrast, contrast);
        gl.uniform1f(uSaturation, saturation);
        gl.uniform1f(uWarmth, warmth);
        gl.uniform1f(uTint, tint);
        gl.uniform1f(uVignette, vignette);

        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }

      animFrameRef.current = requestAnimationFrame(render);
    };

    animFrameRef.current = requestAnimationFrame(render);
    return () => {
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    };
  }, [sharpness, brightness, contrast, saturation, warmth, tint, vignette, initWebGL]);

  // Capture High-Resolution Photo
  const handleTakePhoto = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    setFlashEffect(true);
    setTimeout(() => setFlashEffect(false), 150);

    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const filename = `ClearCam_${timestamp}.jpg`;

    const videoTrack = stream?.getVideoTracks()[0];
    const hasHardwareZoom = Boolean((videoTrack?.getCapabilities?.() as any)?.zoom);

    const finalizePhoto = (blob: Blob | null) => {
      if (!blob) return;
      setCapturedMedia({
        url: URL.createObjectURL(blob),
        blob,
        type: "photo",
        filename,
      });
    };

    if (!hasHardwareZoom && zoom > 1) {
      const tempCanvas = document.createElement("canvas");
      tempCanvas.width = canvas.width;
      tempCanvas.height = canvas.height;
      const tCtx = tempCanvas.getContext("2d");
      if (tCtx) {
        const cropW = canvas.width / zoom;
        const cropH = canvas.height / zoom;
        const cropX = (canvas.width - cropW) / 2;
        const cropY = (canvas.height - cropH) / 2;
        tCtx.drawImage(canvas, cropX, cropY, cropW, cropH, 0, 0, canvas.width, canvas.height);
        tempCanvas.toBlob(finalizePhoto, "image/jpeg", 0.96);
        return;
      }
    }

    canvas.toBlob(finalizePhoto, "image/jpeg", 0.96);
  };

  // Start High-Bitrate Video Recording
  const handleStartRecording = () => {
    if (!canvasRef.current || !stream) return;
    setCapturedMedia(null);
    chunksRef.current = [];

    const canvasStream = canvasRef.current.captureStream(30);
    const combinedStream = new MediaStream([
      ...canvasStream.getVideoTracks(),
      ...stream.getAudioTracks(),
    ]);

    const mimeType = MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
      ? "video/webm;codecs=vp9"
      : "video/mp4";

    const ext = mimeType.includes("mp4") ? "mp4" : "webm";
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const filename = `ClearCam_${timestamp}.${ext}`;

    const recorder = new MediaRecorder(combinedStream, {
      mimeType,
      videoBitsPerSecond: 8000000,
    });
    mediaRecorderRef.current = recorder;

    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunksRef.current.push(e.data);
    };

    recorder.onstop = () => {
      const blob = new Blob(chunksRef.current, { type: mimeType });
      setCapturedMedia({
        url: URL.createObjectURL(blob),
        blob,
        type: "video",
        filename,
      });
    };

    recorder.start();
    setIsRecording(true);
  };

  const handleStopRecording = () => {
    mediaRecorderRef.current?.stop();
    setIsRecording(false);
  };

  const videoTrack = stream?.getVideoTracks()[0];
  const hasHardwareZoom = Boolean((videoTrack?.getCapabilities?.() as any)?.zoom);
  const currentPreset = presets.find((p) => p.id === activePresetId);

  return (
    <main className="flex flex-col items-center justify-between min-h-screen bg-black text-white p-3 select-none">
      {/* Top Bar */}
      <div className="w-full max-w-md flex flex-col gap-1.5 py-1">
        <div className="flex justify-between items-center gap-1">
          <h1 className="text-sm font-bold tracking-wide">ClearCam Pro</h1>
          <div className="flex gap-1.5 flex-wrap justify-end">
            {hasTorch && (
              <button
                onClick={toggleTorch}
                className={`px-2.5 py-1 rounded-full text-xs font-semibold ${
                  torchOn ? "bg-yellow-500 text-black" : "bg-gray-800 text-gray-200"
                }`}
              >
                Flash
              </button>
            )}
            <button
              onClick={() => setNoiseCancel(!noiseCancel)}
              className={`px-2.5 py-1 rounded-full text-xs font-semibold ${
                noiseCancel ? "bg-green-600" : "bg-gray-800"
              }`}
            >
              Mic: {noiseCancel ? "ON" : "OFF"}
            </button>
            <button
              onClick={() => setShowCreator(!showCreator)}
              className={`px-2.5 py-1 rounded-full text-xs font-semibold ${
                showCreator ? "bg-purple-600" : "bg-gray-800 text-purple-300"
              }`}
            >
              {showCreator ? "Close Studio" : "+ Filter Studio"}
            </button>
          </div>
        </div>

        {/* Storage Path Selector Bar */}
        <div className="flex items-center justify-between bg-gray-900/90 px-3 py-1.5 rounded-xl text-xs">
          <span className="text-gray-300 truncate max-w-[65%]">
            Save to: <strong className="text-white">{saveFolderName}</strong>
          </span>
          <button
            onClick={handleChooseFolder}
            className="px-2.5 py-1 bg-gray-800 hover:bg-gray-700 text-blue-400 rounded-lg font-semibold"
          >
            Choose Folder / SD
          </button>
        </div>
      </div>

      {/* Hidden Raw Video Feed */}
      <video ref={rawVideoRef} autoPlay playsInline muted className="hidden" />

      {/* WebGL Enhanced Viewfinder */}
      <div className="relative w-full max-w-md aspect-[9/16] bg-gray-900 rounded-2xl overflow-hidden shadow-xl">
        <canvas
          ref={canvasRef}
          style={
            !hasHardwareZoom && zoom > 1
              ? { transform: `scale(${zoom})`, transformOrigin: "center center" }
              : undefined
          }
          className="w-full h-full object-cover transition-transform duration-75"
        />

        {flashEffect && <div className="absolute inset-0 bg-white opacity-80 pointer-events-none" />}

        {toastMsg && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 bg-blue-600/95 text-white text-xs font-semibold px-3 py-1.5 rounded-full shadow-lg whitespace-nowrap">
            {toastMsg}
          </div>
        )}

        {/* Zoom Slider */}
        {zoomRange && (
          <div className="absolute bottom-14 left-1/2 -translate-x-1/2 bg-black/60 backdrop-blur-sm px-3 py-1 rounded-full flex items-center gap-2">
            <span className="text-xs font-semibold w-9 text-center">{zoom.toFixed(1)}x</span>
            <input
              type="range"
              min={zoomRange.min}
              max={zoomRange.max}
              step={zoomRange.step}
              value={zoom}
              onChange={(e) => handleZoomChange(Number(e.target.value))}
              className="w-28 accent-blue-500"
            />
          </div>
        )}

        {/* Horizontal Filter Strip at Bottom of Viewfinder */}
        <div className="absolute bottom-2 left-0 right-0 px-2 flex gap-1.5 overflow-x-auto no-scrollbar">
          {presets.map((preset) => (
            <button
              key={preset.id}
              onClick={() => applyPreset(preset)}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-colors ${
                activePresetId === preset.id
                  ? "bg-blue-600 text-white shadow"
                  : "bg-black/65 text-gray-200 hover:bg-black/80"
              }`}
            >
              {preset.name}
            </button>
          ))}
        </div>
      </div>

      {/* Custom Filter Creator Studio */}
      {showCreator && (
        <div className="w-full max-w-md flex flex-col gap-2 bg-gray-900/95 p-3 rounded-xl mt-2 text-xs border border-gray-800">
          <div className="flex justify-between items-center border-b border-gray-800 pb-1.5">
            <span className="font-bold text-purple-300">Filter Creator Studio</span>
            {currentPreset?.isCustom && (
              <button
                onClick={() => handleDeleteCustomFilter(currentPreset.id)}
                className="text-red-400 hover:text-red-300 font-semibold"
              >
                Delete "{currentPreset.name}"
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 gap-1.5">
            <div className="flex justify-between items-center">
              <span>Sharpness ({Math.round(sharpness * 100)}%)</span>
              <input
                type="range"
                min="0"
                max="1.2"
                step="0.05"
                value={sharpness}
                onChange={(e) => {
                  setActivePresetId("custom-unsaved");
                  setSharpness(Number(e.target.value));
                }}
                className="w-40 accent-purple-500"
              />
            </div>

            <div className="flex justify-between items-center">
              <span>Brightness ({Math.round(brightness * 100)}%)</span>
              <input
                type="range"
                min="0.7"
                max="1.4"
                step="0.02"
                value={brightness}
                onChange={(e) => {
                  setActivePresetId("custom-unsaved");
                  setBrightness(Number(e.target.value));
                }}
                className="w-40 accent-purple-500"
              />
            </div>

            <div className="flex justify-between items-center">
              <span>Contrast ({Math.round(contrast * 100)}%)</span>
              <input
                type="range"
                min="0.8"
                max="1.5"
                step="0.02"
                value={contrast}
                onChange={(e) => {
                  setActivePresetId("custom-unsaved");
                  setContrast(Number(e.target.value));
                }}
                className="w-40 accent-purple-500"
              />
            </div>

            <div className="flex justify-between items-center">
              <span>Saturation ({Math.round(saturation * 100)}%)</span>
              <input
                type="range"
                min="0"
                max="1.8"
                step="0.05"
                value={saturation}
                onChange={(e) => {
                  setActivePresetId("custom-unsaved");
                  setSaturation(Number(e.target.value));
                }}
                className="w-40 accent-purple-500"
              />
            </div>

            <div className="flex justify-between items-center">
              <span>Warmth ({warmth > 0 ? `+${Math.round(warmth * 100)}` : Math.round(warmth * 100)})</span>
              <input
                type="range"
                min="-0.5"
                max="0.5"
                step="0.02"
                value={warmth}
                onChange={(e) => {
                  setActivePresetId("custom-unsaved");
                  setWarmth(Number(e.target.value));
                }}
                className="w-40 accent-purple-500"
              />
            </div>

            <div className="flex justify-between items-center">
              <span>Tint ({tint > 0 ? `+${Math.round(tint * 100)}` : Math.round(tint * 100)})</span>
              <input
                type="range"
                min="-0.5"
                max="0.5"
                step="0.02"
                value={tint}
                onChange={(e) => {
                  setActivePresetId("custom-unsaved");
                  setTint(Number(e.target.value));
                }}
                className="w-40 accent-purple-500"
              />
            </div>

            <div className="flex justify-between items-center">
              <span>Vignette ({Math.round(vignette * 100)}%)</span>
              <input
                type="range"
                min="0"
                max="0.8"
                step="0.05"
                value={vignette}
                onChange={(e) => {
                  setActivePresetId("custom-unsaved");
                  setVignette(Number(e.target.value));
                }}
                className="w-40 accent-purple-500"
              />
            </div>
          </div>

          {/* Save Custom Filter Input */}
          <div className="flex gap-2 pt-1.5 border-t border-gray-800">
            <input
              type="text"
              placeholder="Name your filter (e.g. Lagos Sunset)"
              value={customFilterName}
              onChange={(e) => setCustomFilterName(e.target.value)}
              className="flex-1 bg-gray-800 text-white px-2.5 py-1.5 rounded-lg outline-none focus:ring-1 focus:ring-purple-500"
            />
            <button
              onClick={handleSaveCustomFilter}
              className="px-3 py-1.5 bg-purple-600 hover:bg-purple-500 rounded-lg font-semibold text-white"
            >
              Save Filter
            </button>
          </div>
        </div>
      )}

      {/* Bottom Controls: Flip | Photo | Video | Save */}
      <div className="w-full max-w-md flex items-center justify-between px-2 py-3">
        <button
          onClick={() =>
            setFacingMode((prev) => (prev === "user" ? "environment" : "user"))
          }
          className="px-3.5 py-2 bg-gray-800 rounded-full text-xs font-semibold"
        >
          Flip
        </button>

        <button
          onClick={handleTakePhoto}
          disabled={isRecording}
          className="w-12 h-12 bg-white rounded-full border-4 border-gray-400 active:scale-95 disabled:opacity-40"
          aria-label="Take Photo"
          title="Take Photo"
        />

        {!isRecording ? (
          <button
            onClick={handleStartRecording}
            className="w-16 h-16 bg-red-600 rounded-full border-4 border-white active:scale-95"
            aria-label="Start Video Recording"
            title="Record Video"
          />
        ) : (
          <button
            onClick={handleStopRecording}
            className="w-16 h-16 bg-gray-200 rounded-2xl border-4 border-red-600 animate-pulse"
            aria-label="Stop Video Recording"
            title="Stop Recording"
          />
        )}

        {capturedMedia ? (
          <button
            onClick={handleSaveMedia}
            className="px-3.5 py-2 bg-blue-600 hover:bg-blue-500 rounded-full text-xs font-semibold"
          >
            Save {capturedMedia.type === "photo" ? "JPG" : "Vid"}
          </button>
        ) : (
          <div className="w-14" />
        )}
      </div>
    </main>
  );
}
