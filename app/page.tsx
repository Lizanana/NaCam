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

const DEFAULT_FILTERS: FilterPreset[] = [
  { id: "pro-hd", name: "Ultra Crisp", sharpness: 0.75, brightness: 1.05, contrast: 1.15, saturation: 1.08, warmth: 0.02, tint: 0.0, vignette: 0.0, isCustom: false },
  { id: "hd-clean", name: "HD Clean", sharpness: 0.45, brightness: 1.03, contrast: 1.10, saturation: 1.05, warmth: 0.0, tint: 0.0, vignette: 0.0, isCustom: false },
  { id: "natural", name: "Natural", sharpness: 0.0, brightness: 1.0, contrast: 1.0, saturation: 1.0, warmth: 0.0, tint: 0.0, vignette: 0.0, isCustom: false },
  { id: "vivid", name: "Vivid Pop", sharpness: 0.55, brightness: 1.05, contrast: 1.18, saturation: 1.32, warmth: 0.04, tint: 0.0, vignette: 0.05, isCustom: false },
  { id: "golden", name: "Golden Glow", sharpness: 0.45, brightness: 1.06, contrast: 1.12, saturation: 1.14, warmth: 0.16, tint: 0.02, vignette: 0.15, isCustom: false },
  { id: "cinema", name: "Cool Cinema", sharpness: 0.60, brightness: 0.98, contrast: 1.22, saturation: 0.92, warmth: -0.14, tint: 0.04, vignette: 0.22, isCustom: false },
  { id: "noir", name: "Noir B&W", sharpness: 0.70, brightness: 1.04, contrast: 1.35, saturation: 0.0, warmth: 0.0, tint: 0.0, vignette: 0.28, isCustom: false },
];

const VERTEX_SHADER = `
  attribute vec2 a_position;
  attribute vec2 a_texCoord;
  varying vec2 v_texCoord;
  void main() {
    gl_Position = vec4(a_position, 0.0, 1.0);
    v_texCoord = a_texCoord;
  }
`;

// Multi-radius unsharp mask + local clarity micro-contrast + chroma denoise
const FRAGMENT_SHADER = `
  precision highp float;
  uniform sampler2D u_image;
  uniform vec2 u_texelSize;
  uniform float u_sharpness;
  uniform float u_brightness;
  uniform float u_contrast;
  uniform float u_saturation;
  uniform float u_warmth;
  uniform float u_tint;
  uniform float u_vignette;
  uniform float u_zoom;
  uniform float u_mirror;
  varying vec2 v_texCoord;

  vec3 rgb2ycbcr(vec3 c) {
    float y = 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
    float cb = (c.b - y) * 0.564 + 0.5;
    float cr = (c.r - y) * 0.713 + 0.5;
    return vec3(y, cb, cr);
  }

  vec3 ycbcr2rgb(vec3 ycc) {
    float y = ycc.x;
    float cb = (ycc.y - 0.5) / 0.564;
    float cr = (ycc.z - 0.5) / 0.713;
    return vec3(y + cr, y - 0.194 * cb - 0.509 * cr, y + cb);
  }

  void main() {
    vec2 uv = v_texCoord;
    if (u_mirror > 0.5) {
      uv.x = 1.0 - uv.x;
    }
    uv = (uv - 0.5) / u_zoom + 0.5;

    vec4 center = texture2D(u_image, uv);
    vec2 dx = vec2(u_texelSize.x, 0.0);
    vec2 dy = vec2(0.0, u_texelSize.y);

    // 8-neighbor fine detail sampling
    vec3 n  = texture2D(u_image, uv - dy).rgb;
    vec3 s  = texture2D(u_image, uv + dy).rgb;
    vec3 e  = texture2D(u_image, uv + dx).rgb;
    vec3 w  = texture2D(u_image, uv - dx).rgb;
    vec3 ne = texture2D(u_image, uv + dx - dy).rgb;
    vec3 nw = texture2D(u_image, uv - dx - dy).rgb;
    vec3 se = texture2D(u_image, uv + dx + dy).rgb;
    vec3 sw = texture2D(u_image, uv - dx + dy).rgb;

    // Wider 2px blur for local clarity (removes foggy haze)
    vec3 n2 = texture2D(u_image, uv - dy * 2.2).rgb;
    vec3 s2 = texture2D(u_image, uv + dy * 2.2).rgb;
    vec3 e2 = texture2D(u_image, uv + dx * 2.2).rgb;
    vec3 w2 = texture2D(u_image, uv - dx * 2.2).rgb;

    // Chroma noise reduction (smooths color speckles in dim lighting without blurring edges)
    vec3 yccC = rgb2ycbcr(center.rgb);
    vec2 avgChroma = (
      rgb2ycbcr(n).yz + rgb2ycbcr(s).yz + rgb2ycbcr(e).yz + rgb2ycbcr(w).yz + yccC.yz
    ) / 5.0;
    vec3 cleanRgb = ycbcr2rgb(vec3(yccC.x, mix(yccC.yz, avgChroma, 0.55)));

    // Fine edge sharpening + local micro-contrast
    vec3 fineBlur = (n + s + e + w) * 0.15 + (ne + nw + se + sw) * 0.10;
    vec3 wideBlur = (n2 + s2 + e2 + w2) * 0.25;
    vec3 fineDetail = cleanRgb - fineBlur;
    vec3 clarityDetail = cleanRgb - wideBlur;

    vec3 color = cleanRgb + fineDetail * (u_sharpness * 1.45) + clarityDetail * (u_sharpness * 0.45);

    // Brightness & S-curve contrast
    color = color * u_brightness;
    color = (color - 0.5) * u_contrast + 0.5;

    // Warmth & Tint
    color.r += u_warmth;
    color.b -= u_warmth;
    color.g += u_tint;

    // Saturation
    float luma = dot(color, vec3(0.299, 0.587, 0.114));
    color = mix(vec3(luma), color, u_saturation);

    // Vignette
    float dist = distance(v_texCoord, vec2(0.5, 0.5));
    color *= smoothstep(0.85, 0.85 - (u_vignette * 0.65 + 0.01), dist);

    gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
  }
`;

export default function NaCamApp() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const glRef = useRef<WebGLRenderingContext | null>(null);
  const programRef = useRef<WebGLProgram | null>(null);
  const textureRef = useRef<WebGLTexture | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const [facingMode, setFacingMode] = useState<"user" | "environment">("environment");
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [activeDeviceIndex, setActiveDeviceIndex] = useState<number>(0);
  const [isSwitchingCam, setIsSwitchingCam] = useState(false);

  const [isRecording, setIsRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [noiseCancel, setNoiseCancel] = useState(true);
  const [torchOn, setTorchOn] = useState(false);
  const [hasTorch, setHasTorch] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [hwZoomRange, setHwZoomRange] = useState<{ min: number; max: number } | null>(null);
  const [flashEffect, setFlashEffect] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [camResolution, setCamResolution] = useState<string>("");

  // Filters & Studio
  const [filters, setFilters] = useState<FilterPreset[]>(DEFAULT_FILTERS);
  const [activeFilterId, setActiveFilterId] = useState<string>("pro-hd");
  const [showStudio, setShowStudio] = useState(false);
  const [customName, setCustomName] = useState("");
  const [draft, setDraft] = useState<Omit<FilterPreset, "id" | "name">>({
    sharpness: 0.75,
    brightness: 1.05,
    contrast: 1.15,
    saturation: 1.08,
    warmth: 0.02,
    tint: 0.0,
    vignette: 0.0,
  });

  // Storage Path State
  const [dirHandle, setDirHandle] = useState<any>(null);
  const [folderLabel, setFolderLabel] = useState<string>("Default Downloads");
  const [showStorageHelp, setShowStorageHelp] = useState(false);

  const activeFilter = filters.find((f) => f.id === activeFilterId) || filters[0];

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3200);
  };

  // Load saved custom filters
  useEffect(() => {
    try {
      const saved = localStorage.getItem("nacam_custom_filters");
      if (saved) {
        const parsed: FilterPreset[] = JSON.parse(saved);
        setFilters([...DEFAULT_FILTERS, ...parsed]);
      }
    } catch {}
  }, []);

  // Recording timer
  useEffect(() => {
    if (!isRecording) {
      setRecordSeconds(0);
      return;
    }
    const timer = setInterval(() => setRecordSeconds((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [isRecording]);

  // Robust Camera Start (stops old stream completely + enumerates exact deviceId fallback)
  const startCamera = useCallback(
    async (targetFacing: "user" | "environment", specificDeviceId?: string) => {
      setIsSwitchingCam(true);
      setTorchOn(false);

      // 1. Fully release previous hardware lock before requesting new camera (critical for Android/Infinix)
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => {
          track.stop();
        });
        streamRef.current = null;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }

      // Small hardware release delay so Android camera HAL doesn't throw NotReadableError
      await new Promise((r) => setTimeout(r, 180));

      const audioConstraints = {
        noiseSuppression: noiseCancel,
        echoCancellation: noiseCancel,
        autoGainControl: true,
      };

      const constraintAttempts: MediaStreamConstraints[] = [];

      if (specificDeviceId) {
        constraintAttempts.push({
          video: {
            deviceId: { exact: specificDeviceId },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            frameRate: { ideal: 30 },
          },
          audio: audioConstraints,
        });
      }

      // Attempt 1: Exact facingMode + 1080p
      constraintAttempts.push({
        video: {
          facingMode: { exact: targetFacing },
          width: { ideal: 1920, min: 1280 },
          height: { ideal: 1080, min: 720 },
          frameRate: { ideal: 30 },
        },
        audio: audioConstraints,
      });

      // Attempt 2: Ideal facingMode + 1080p
      constraintAttempts.push({
        video: {
          facingMode: { ideal: targetFacing },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: audioConstraints,
      });

      // Attempt 3: Basic video fallback
      constraintAttempts.push({
        video: { facingMode: targetFacing },
        audio: audioConstraints,
      });

      let acquiredStream: MediaStream | null = null;
      for (const constraints of constraintAttempts) {
        try {
          acquiredStream = await navigator.mediaDevices.getUserMedia(constraints);
          if (acquiredStream) break;
        } catch {
          // Try next fallback constraint
        }
      }

      if (!acquiredStream) {
        setIsSwitchingCam(false);
        showToast("Could not switch camera. Please check permissions.");
        return;
      }

      streamRef.current = acquiredStream;

      // Refresh device list after permission is granted so labels & deviceIds are visible
      try {
        const allDevices = await navigator.mediaDevices.enumerateDevices();
        const cams = allDevices.filter((d) => d.kind === "videoinput");
        setVideoDevices(cams);
        const currentTrack = acquiredStream.getVideoTracks()[0];
        const currentSettings = currentTrack.getSettings();
        const idx = cams.findIndex((c) => c.deviceId === currentSettings.deviceId);
        if (idx >= 0) setActiveDeviceIndex(idx);
      } catch {}

      const videoTrack = acquiredStream.getVideoTracks()[0];
      const settings = videoTrack.getSettings();
      if (settings.width && settings.height) {
        setCamResolution(`${settings.width}x${settings.height}`);
      }

      const caps = (videoTrack.getCapabilities?.() || {}) as any;
      setHasTorch(Boolean(caps.torch));

      if (caps.zoom) {
        setHwZoomRange({ min: caps.zoom.min || 1, max: Math.min(caps.zoom.max || 4, 6) });
        setZoom(caps.zoom.min || 1);
      } else {
        setHwZoomRange(null);
        setZoom(1);
      }

      // Force continuous autofocus & continuous exposure if supported
      try {
        const advanced: any[] = [];
        if (caps.focusMode?.includes("continuous")) advanced.push({ focusMode: "continuous" });
        if (caps.exposureMode?.includes("continuous")) advanced.push({ exposureMode: "continuous" });
        if (caps.whiteBalanceMode?.includes("continuous")) advanced.push({ whiteBalanceMode: "continuous" });
        if (advanced.length > 0) {
          await videoTrack.applyConstraints({ advanced });
        }
      } catch {}

      if (videoRef.current) {
        videoRef.current.srcObject = acquiredStream;
        try {
          await videoRef.current.play();
        } catch {}
      }

      setIsSwitchingCam(false);
    },
    [noiseCancel]
  );

  useEffect(() => {
    startCamera(facingMode);
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, [facingMode, startCamera]);

  // Dedicated Flip Camera handler (cycles physical lenses if facingMode fails)
  const handleFlipCamera = async () => {
    if (isSwitchingCam || isRecording) return;

    const nextFacing = facingMode === "environment" ? "user" : "environment";

    // If browser exposes multiple cameras, find one matching the opposite facing label or cycle index
    if (videoDevices.length > 1) {
      const targetKeyword = nextFacing === "user" ? "front" : "back";
      const matchedCam = videoDevices.find((d) =>
        d.label.toLowerCase().includes(targetKeyword)
      );
      if (matchedCam) {
        setFacingMode(nextFacing);
        await startCamera(nextFacing, matchedCam.deviceId);
        return;
      }

      // Otherwise cycle to the next physical camera deviceId
      const nextIdx = (activeDeviceIndex + 1) % videoDevices.length;
      setActiveDeviceIndex(nextIdx);
      setFacingMode(nextFacing);
      await startCamera(nextFacing, videoDevices[nextIdx].deviceId);
      return;
    }

    setFacingMode(nextFacing);
  };

  // Tap-to-Focus trigger on viewfinder
  const handleTapFocus = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    const caps = (track.getCapabilities?.() || {}) as any;
    try {
      if (caps.focusMode?.includes("single-shot")) {
        await track.applyConstraints({ advanced: [{ focusMode: "single-shot" } as any] });
        setTimeout(() => {
          if (caps.focusMode?.includes("continuous")) {
            track.applyConstraints({ advanced: [{ focusMode: "continuous" } as any] }).catch(() => {});
          }
        }, 1200);
        showToast("Refocused");
      } else if (caps.focusMode?.includes("continuous")) {
        await track.applyConstraints({ advanced: [{ focusMode: "continuous" } as any] });
        showToast("Auto-focus locked");
      }
    } catch {}
  };

  // Toggle Flashlight / Torch
  const handleToggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    try {
      const next = !torchOn;
      await track.applyConstraints({ advanced: [{ torch: next } as any] });
      setTorchOn(next);
    } catch {
      showToast("Flash not available on this lens");
    }
  };

  // Zoom Change
  const handleZoomChange = async (val: number) => {
    setZoom(val);
    const track = streamRef.current?.getVideoTracks()[0];
    if (track && hwZoomRange) {
      try {
        await track.applyConstraints({ advanced: [{ zoom: val } as any] });
      } catch {}
    }
  };

  // Initialize WebGL Shader
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext("webgl", { preserveDrawingBuffer: true });
    if (!gl) return;
    glRef.current = gl;

    const compile = (type: number, src: string) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      return shader;
    };

    const program = gl.createProgram()!;
    gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX_SHADER));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER));
    gl.linkProgram(program);
    gl.useProgram(program);
    programRef.current = program;

    const posBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );
    const posLoc = gl.getAttribLocation(program, "a_position");
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    const texBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, texBuf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 0]),
      gl.STATIC_DRAW
    );
    const texLoc = gl.getAttribLocation(program, "a_texCoord");
    gl.enableVertexAttribArray(texLoc);
    gl.vertexAttribPointer(texLoc, 2, gl.FLOAT, false, 0, 0);

    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    textureRef.current = texture;
  }, []);

  // Render Loop
  useEffect(() => {
    const render = () => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      const gl = glRef.current;
      const program = programRef.current;

      if (video && canvas && gl && program && video.readyState >= 2) {
        if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          gl.viewport(0, 0, canvas.width, canvas.height);
        }

        const f = showStudio
          ? draft
          : {
              sharpness: activeFilter.sharpness,
              brightness: activeFilter.brightness,
              contrast: activeFilter.contrast,
              saturation: activeFilter.saturation,
              warmth: activeFilter.warmth,
              tint: activeFilter.tint,
              vignette: activeFilter.vignette,
            };

        gl.useProgram(program);
        gl.bindTexture(gl.TEXTURE_2D, textureRef.current);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);

        gl.uniform2f(gl.getUniformLocation(program, "u_texelSize"), 1 / canvas.width, 1 / canvas.height);
        gl.uniform1f(gl.getUniformLocation(program, "u_sharpness"), f.sharpness);
        gl.uniform1f(gl.getUniformLocation(program, "u_brightness"), f.brightness);
        gl.uniform1f(gl.getUniformLocation(program, "u_contrast"), f.contrast);
        gl.uniform1f(gl.getUniformLocation(program, "u_saturation"), f.saturation);
        gl.uniform1f(gl.getUniformLocation(program, "u_warmth"), f.warmth);
        gl.uniform1f(gl.getUniformLocation(program, "u_tint"), f.tint);
        gl.uniform1f(gl.getUniformLocation(program, "u_vignette"), f.vignette);
        gl.uniform1f(gl.getUniformLocation(program, "u_zoom"), hwZoomRange ? 1.0 : zoom);
        gl.uniform1f(gl.getUniformLocation(program, "u_mirror"), facingMode === "user" ? 1.0 : 0.0);

        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }
      animFrameRef.current = requestAnimationFrame(render);
    };

    animFrameRef.current = requestAnimationFrame(render);
    return () => {
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    };
  }, [activeFilter, showStudio, draft, zoom, hwZoomRange, facingMode]);

  // Save Blob to Selected Folder or Browser Download
  const saveMediaFile = async (blob: Blob, filename: string) => {
    if (dirHandle) {
      try {
        const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(blob);
        await writable.close();
        showToast(`Saved to ${folderLabel}: ${filename}`);
        return;
      } catch {
        showToast("Folder permission expired—saving to Downloads");
        setDirHandle(null);
        setFolderLabel("Default Downloads");
      }
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    showToast(`Saved: ${filename}`);
  };

  // Choose Storage Folder (Internal / SD Card)
  const handleChooseStorage = async () => {
    if (typeof (window as any).showDirectoryPicker === "function") {
      try {
        const handle = await (window as any).showDirectoryPicker({ mode: "readwrite" });
        setDirHandle(handle);
        setFolderLabel(handle.name || "Custom Folder");
        showToast(`Save path set to: ${handle.name}`);
      } catch {}
    } else {
      setShowStorageHelp(true);
    }
  };

  // Capture High-Res Photo (98% JPEG quality)
  const handleTakePhoto = () => {
    if (!canvasRef.current) return;
    setFlashEffect(true);
    setTimeout(() => setFlashEffect(false), 160);

    canvasRef.current.toBlob(
      (blob) => {
        if (blob) {
          saveMediaFile(blob, `NaCam_IMG_${Date.now()}.jpg`);
        }
      },
      "image/jpeg",
      0.98
    );
  };

  // Record 10 Mbps High-Bitrate Video
  const handleStartRecording = () => {
    if (!canvasRef.current || !streamRef.current) return;
    chunksRef.current = [];

    const canvasStream = canvasRef.current.captureStream(30);
    const audioTracks = streamRef.current.getAudioTracks();
    const combined = new MediaStream([...canvasStream.getVideoTracks(), ...audioTracks]);

    const mimeType = MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
      ? "video/webm;codecs=vp9"
      : MediaRecorder.isTypeSupported("video/webm")
      ? "video/webm"
      : "video/mp4";

    const recorder = new MediaRecorder(combined, {
      mimeType,
      videoBitsPerSecond: 10000000,
    });
    mediaRecorderRef.current = recorder;

    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunksRef.current.push(e.data);
    };

    recorder.onstop = () => {
      const ext = mimeType.includes("mp4") ? "mp4" : "webm";
      const blob = new Blob(chunksRef.current, { type: mimeType });
      saveMediaFile(blob, `NaCam_VID_${Date.now()}.${ext}`);
    };

    recorder.start();
    setIsRecording(true);
  };

  const handleStopRecording = () => {
    mediaRecorderRef.current?.stop();
    setIsRecording(false);
  };

  // Save Custom Filter
  const handleSaveCustomFilter = () => {
    const cleanName = customName.trim() || `Custom ${filters.length - DEFAULT_FILTERS.length + 1}`;
    const newFilter: FilterPreset = {
      id: `custom-${Date.now()}`,
      name: cleanName,
      ...draft,
      isCustom: true,
    };
    const updated = [...filters, newFilter];
    setFilters(updated);
    setActiveFilterId(newFilter.id);
    setCustomName("");
    setShowStudio(false);

    const customOnly = updated.filter((f) => f.isCustom);
    localStorage.setItem("nacam_custom_filters", JSON.stringify(customOnly));
    showToast(`Filter "${cleanName}" saved!`);
  };

  const handleDeleteCustomFilter = (id: string) => {
    const updated = filters.filter((f) => f.id !== id);
    setFilters(updated);
    if (activeFilterId === id) setActiveFilterId("pro-hd");
    const customOnly = updated.filter((f) => f.isCustom);
    localStorage.setItem("nacam_custom_filters", JSON.stringify(customOnly));
    showToast("Filter deleted");
  };

  const formatTime = (sec: number) => {
    const m = Math.floor(sec / 60).toString().padStart(2, "0");
    const s = (sec % 60).toString().padStart(2, "0");
    return `${m}:${s}`;
  };

  return (
    <main className="relative flex flex-col justify-between min-h-screen bg-black text-white select-none overflow-hidden">
      <video ref={videoRef} autoPlay playsInline muted className="hidden" />

      {/* Top Controls */}
      <header className="z-20 flex items-center justify-between px-3 pt-3 pb-2 bg-gradient-to-b from-black/85 to-transparent">
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setNoiseCancel(!noiseCancel)}
            className={`px-2.5 py-1.5 rounded-full text-xs font-semibold transition ${
              noiseCancel ? "bg-emerald-600 text-white" : "bg-zinc-800 text-zinc-300"
            }`}
          >
            {noiseCancel ? "Mic Clean ON" : "Mic Raw"}
          </button>

          {hasTorch && (
            <button
              onClick={handleToggleTorch}
              className={`px-2.5 py-1.5 rounded-full text-xs font-semibold transition ${
                torchOn ? "bg-amber-500 text-black" : "bg-zinc-800 text-zinc-300"
              }`}
            >
              {torchOn ? "Flash ON" : "Flash"}
            </button>
          )}
        </div>

        {isRecording ? (
          <div className="px-3 py-1 rounded-full bg-red-600/90 text-xs font-bold tracking-wider animate-pulse">
            REC {formatTime(recordSeconds)}
          </div>
        ) : (
          <button
            onClick={handleChooseStorage}
            className="px-2.5 py-1.5 rounded-full bg-zinc-800/90 border border-zinc-700 text-xs text-zinc-200 max-w-[135px] truncate"
          >
            Save: {folderLabel}
          </button>
        )}

        <button
          onClick={() => {
            if (!showStudio) {
              setDraft({
                sharpness: activeFilter.sharpness,
                brightness: activeFilter.brightness,
                contrast: activeFilter.contrast,
                saturation: activeFilter.saturation,
                warmth: activeFilter.warmth,
                tint: activeFilter.tint,
                vignette: activeFilter.vignette,
              });
            }
            setShowStudio(!showStudio);
          }}
          className={`px-2.5 py-1.5 rounded-full text-xs font-semibold transition ${
            showStudio ? "bg-blue-600 text-white" : "bg-zinc-800 text-zinc-200"
          }`}
        >
          {showStudio ? "Close Studio" : "+ Filter Studio"}
        </button>
      </header>

      {/* Live WebGL Viewfinder (Tap to Refocus) */}
      <div
        onClick={handleTapFocus}
        className="relative flex-1 flex items-center justify-center overflow-hidden mx-2 rounded-2xl bg-zinc-950"
      >
        <canvas ref={canvasRef} className="w-full h-full object-cover" />
        {flashEffect && <div className="absolute inset-0 bg-white/85 pointer-events-none" />}

        {camResolution && (
          <div className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded bg-black/60 text-[10px] text-zinc-300 font-mono">
            {facingMode === "user" ? "FRONT" : "BACK"} • {camResolution}
          </div>
        )}

        {toastMsg && (
          <div className="absolute top-9 left-1/2 -translate-x-1/2 px-3.5 py-1.5 rounded-full bg-black/85 border border-zinc-700 text-xs text-white shadow-lg whitespace-nowrap z-30">
            {toastMsg}
          </div>
        )}

        {/* Zoom Slider */}
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-2 bg-black/65 backdrop-blur-sm px-3 py-1 rounded-full border border-white/10"
        >
          <span className="text-[11px] font-mono text-zinc-300">{zoom.toFixed(1)}x</span>
          <input
            type="range"
            min={hwZoomRange ? hwZoomRange.min : 1}
            max={hwZoomRange ? hwZoomRange.max : 4}
            step={0.1}
            value={zoom}
            onChange={(e) => handleZoomChange(parseFloat(e.target.value))}
            className="w-28 accent-blue-500"
          />
        </div>
      </div>

      {/* Custom Filter Creator Studio Panel */}
      {showStudio && (
        <section className="z-30 mx-2 mt-2 p-3 rounded-2xl bg-zinc-900/95 border border-zinc-800 text-xs space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-bold text-sm text-white">Filter Creator Studio</span>
            {activeFilter.isCustom && (
              <button
                onClick={() => handleDeleteCustomFilter(activeFilter.id)}
                className="text-red-400 underline text-xs"
              >
                Delete "{activeFilter.name}"
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
            <label className="flex flex-col">
              <span className="text-zinc-400">Ultra Sharpness ({Math.round(draft.sharpness * 100)}%)</span>
              <input
                type="range"
                min="0"
                max="1.5"
                step="0.05"
                value={draft.sharpness}
                onChange={(e) => setDraft({ ...draft, sharpness: parseFloat(e.target.value) })}
                className="accent-blue-500"
              />
            </label>

            <label className="flex flex-col">
              <span className="text-zinc-400">Brightness ({Math.round(draft.brightness * 100)}%)</span>
              <input
                type="range"
                min="0.7"
                max="1.45"
                step="0.02"
                value={draft.brightness}
                onChange={(e) => setDraft({ ...draft, brightness: parseFloat(e.target.value) })}
                className="accent-blue-500"
              />
            </label>

            <label className="flex flex-col">
              <span className="text-zinc-400">Contrast ({Math.round(draft.contrast * 100)}%)</span>
              <input
                type="range"
                min="0.8"
                max="1.55"
                step="0.02"
                value={draft.contrast}
                onChange={(e) => setDraft({ ...draft, contrast: parseFloat(e.target.value) })}
                className="accent-blue-500"
              />
            </label>

            <label className="flex flex-col">
              <span className="text-zinc-400">Saturation ({Math.round(draft.saturation * 100)}%)</span>
              <input
                type="range"
                min="0"
                max="1.8"
                step="0.05"
                value={draft.saturation}
                onChange={(e) => setDraft({ ...draft, saturation: parseFloat(e.target.value) })}
                className="accent-blue-500"
              />
            </label>

            <label className="flex flex-col">
              <span className="text-zinc-400">Warmth ({Math.round(draft.warmth * 100)})</span>
              <input
                type="range"
                min="-0.25"
                max="0.25"
                step="0.01"
                value={draft.warmth}
                onChange={(e) => setDraft({ ...draft, warmth: parseFloat(e.target.value) })}
                className="accent-amber-500"
              />
            </label>

            <label className="flex flex-col">
              <span className="text-zinc-400">Vignette ({Math.round(draft.vignette * 100)}%)</span>
              <input
                type="range"
                min="0"
                max="0.8"
                step="0.05"
                value={draft.vignette}
                onChange={(e) => setDraft({ ...draft, vignette: parseFloat(e.target.value) })}
                className="accent-blue-500"
              />
            </label>
          </div>

          <div className="flex gap-2 pt-1">
            <input
              type="text"
              placeholder="Name your filter (e.g. Lagos Crisp)"
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              className="flex-1 px-2.5 py-1.5 rounded-lg bg-zinc-800 border border-zinc-700 text-white text-xs outline-none"
            />
            <button
              onClick={handleSaveCustomFilter}
              className="px-3.5 py-1.5 rounded-lg bg-blue-600 font-semibold text-white text-xs"
            >
              Save Filter
            </button>
          </div>
        </section>
      )}

      {/* Horizontal Filter Bar */}
      <div className="z-20 flex gap-2 overflow-x-auto px-3 pt-2.5 pb-1 no-scrollbar">
        {filters.map((f) => {
          const selected = f.id === activeFilterId && !showStudio;
          return (
            <button
              key={f.id}
              onClick={() => {
                setShowStudio(false);
                setActiveFilterId(f.id);
              }}
              className={`px-3 py-1 rounded-full text-xs font-medium whitespace-nowrap transition ${
                selected
                  ? "bg-white text-black font-bold"
                  : "bg-zinc-900 text-zinc-300 border border-zinc-800"
              }`}
            >
              {f.name}
            </button>
          );
        })}
      </div>

      {/* Bottom Shutter Controls */}
      <footer className="z-20 flex items-center justify-around px-4 py-4 bg-black">
        <button
          type="button"
          disabled={isSwitchingCam || isRecording}
          onClick={handleFlipCamera}
          className="px-4 py-2.5 rounded-full bg-zinc-800 active:bg-zinc-700 disabled:opacity-50 text-xs font-semibold"
        >
          {isSwitchingCam ? "Switching..." : "Flip Cam"}
        </button>

        {/* Photo Shutter */}
        <button
          type="button"
          onClick={handleTakePhoto}
          className="w-14 h-14 rounded-full bg-white border-4 border-zinc-400 active:scale-95 transition flex items-center justify-center"
          aria-label="Take Photo"
        >
          <span className="text-[10px] font-bold text-black">PHOTO</span>
        </button>

        {/* Video Record / Stop */}
        {!isRecording ? (
          <button
            type="button"
            onClick={handleStartRecording}
            className="w-16 h-16 rounded-full bg-red-600 border-4 border-white active:scale-95 transition flex items-center justify-center"
            aria-label="Record Video"
          >
            <span className="text-[10px] font-bold text-white">REC</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={handleStopRecording}
            className="w-16 h-16 rounded-2xl bg-zinc-100 border-4 border-red-600 active:scale-95 transition flex items-center justify-center"
            aria-label="Stop Recording"
          >
            <span className="w-5 h-5 bg-red-600 rounded-sm" />
          </button>
        )}
      </footer>

      {/* Android Chrome SD Card / Internal Storage Modal */}
      {showStorageHelp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div className="max-w-sm w-full bg-zinc-900 border border-zinc-700 rounded-2xl p-4 space-y-3 text-xs">
            <h2 className="text-sm font-bold text-white">Choose Internal or SD Card Storage</h2>
            <p className="text-zinc-300 leading-relaxed">
              Mobile Chrome manages SD card permissions through browser settings:
            </p>
            <ol className="list-decimal pl-4 space-y-1.5 text-zinc-200">
              <li>Tap the <strong>3 dots (⋮)</strong> in Chrome&apos;s top-right corner.</li>
              <li>Go to <strong>Downloads</strong> -&gt; tap the <strong>Settings gear (⚙)</strong>.</li>
              <li>Tap <strong>Download location</strong> and select <strong>SD Card</strong> or <strong>Internal Storage</strong>.</li>
              <li>Turn on <strong>Ask where to save files</strong> to pick every time you capture.</li>
            </ol>
            <button
              onClick={() => setShowStorageHelp(false)}
              className="w-full py-2 rounded-xl bg-blue-600 text-white font-semibold"
            >
              Got It
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
