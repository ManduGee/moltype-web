"use client";

import { useRef, useEffect, useState, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import Header, { HEADER_H } from "@/components/Header";
import { RETURN_TO_GALLERY_KEY } from "@/components/MotionScatterGallery";

// ─── Constants ────────────────────────────────────────────────────────────────
const CELL       = 12;
const BRUSH_MIN  = 20;
const BRUSH_MAX  = 120;
const BRUSH_STEP = 8;
const BRUSH_DEF  = 55;
const SWITCH_DELAY = 3000;
const FILL_DONE  = 0.99;

// logo-outline.png 원본 비율 — fallback값 (실제 이미지 로드 후 덮어씀)
const OUTLINE_FALLBACK_RATIO = 941 / 1672;

// 드로잉 패턴
const LINE_SRCS = [
  "/graphic_line-01.jpg",
  "/graphic_line-02.jpg",
  "/graphic_line-03.jpg",
  "/graphic_line-04.jpg",
  "/graphic_line-05.jpg",
  "/graphic_line-06.jpg",
] as const;

// ─── Component ────────────────────────────────────────────────────────────────
// startCompleted: 상품 페이지에서 뒤로 돌아온 경우처럼, 드로잉을 건너뛰고
// 처음부터 '완료' 상태(스크롤 잠금 해제)로 시작해야 할 때 true를 넘긴다.
export default function InteractiveLogoIntro({ startCompleted = false }: { startCompleted?: boolean } = {}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // ── 오프스크린 캔버스 ─────────────────────────────────────────────────────
  // accumCanvas   : 누적 드로잉. NEVER clearRect.
  // fillMaskCanvas: Logo_White_Area.png 를 LOGO_W×LOGO_H 로 그린 것. 픽셀 캐시.
  // tempCanvas    : source-in 합성용. 반드시 LOGO_W×LOGO_H.
  // tiledPats     : 6개 패턴 pre-tile
  const accumRef    = useRef<HTMLCanvasElement | null>(null);
  const fillMaskRef = useRef<HTMLCanvasElement | null>(null);
  const tempRef     = useRef<HTMLCanvasElement | null>(null);
  const tiledPats   = useRef<HTMLCanvasElement[]>([]);

  // ── 로고 레이아웃 ─────────────────────────────────────────────────────────
  // logo-outline.png 비율 기준으로 1회 계산 → 모든 이미지에 동일 적용
  const logoRect  = useRef({ x: 0, y: 0, w: 0, h: 0 });
  const dprRef    = useRef(1);

  // ── fill mask 픽셀 캐시 (getImageData 1회) ────────────────────────────────
  const maskPixels = useRef<Uint8ClampedArray | null>(null);
  const maskReady  = useRef(false);
  const patsLoaded = useRef(0);

  // ── 드로잉 상태 ───────────────────────────────────────────────────────────
  const isDrawing    = useRef(false);
  // 그리기 경로의 단계별 횟수: 캔버스 mousedown → 그리는 중 mousemove → 로고 안쪽 판정 → 칸 채움
  const dbgCount = useRef({ down: 0, move: 0, moveDrawing: 0, inside: 0, filled: 0 });
  const pendingX     = useRef<number | null>(null);
  const pendingY     = useRef<number | null>(null);
  const prevPt       = useRef({ x: 0, y: 0 });
  const brushR       = useRef(BRUSH_DEF);
  const layerIdx     = useRef(0);
  const patternTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── 채움 격자 ─────────────────────────────────────────────────────────────
  const filledCells = useRef(new Set<string>());
  const totalCells  = useRef(1);

  // ── 기타 ──────────────────────────────────────────────────────────────────
  const rafRef           = useRef(0);
  const completedRef     = useRef(false);
  const hasStartedRef    = useRef(false);
  // v11: outline 실제 비율을 로드 후 저장 (941/1672 하드코딩 제거)
  const outlineNaturalRef = useRef<{ w: number; h: number } | null>(null);

  // ── React state (UI) ─────────────────────────────────────────────────────
  const [mounted,         setMounted]         = useState(false);
  const [fillRatio,       setFillRatio]       = useState(0);
  const [hasStarted,      setHasStarted]      = useState(false);
  const [isComplete,      setIsComplete]      = useState(startCompleted);
  const [showSlogan,      setShowSlogan]      = useState(startCompleted);
  const [progressOpacity, setProgressOpacity] = useState(startCompleted ? 0 : 1);
  // v10: 털 로고 전환 제거 — outline/canvas opacity 고정, fur 없음
  // 브러시 커서 위치는 React 상태로 두지 않는다 — 마우스가 움직일 때마다 인트로 전체(헤더 포함)가
  // 다시 렌더링돼 그리는 동안 렉이 걸렸다. ref로 DOM 스타일만 직접 바꾼다.
  const cursorElRef  = useRef<HTMLDivElement>(null);
  const cursorPosRef = useRef({ x: -300, y: -300 });
  const setCursorPos = (p: { x: number; y: number }) => {
    cursorPosRef.current = p;
    const el = cursorElRef.current;
    if (el) el.style.transform = `translate(${p.x}px, ${p.y}px)`;
  };
  // 캔버스를 다시 그려야 하는지 — 아무것도 바뀌지 않았는데 매 프레임 전체를 다시 그리던 것을 막는다
  const dirtyRef = useRef(true);
  const lastRatioRef = useRef(0);
  const [cursorInside,    setCursorInsideState] = useState(false);
  const cursorInsideRef = useRef(false);
  const setCursorInside = (v: boolean) => {
    if (cursorInsideRef.current === v) return;
    cursorInsideRef.current = v;
    setCursorInsideState(v);
  };
  const [brushVis,        setBrushVis]        = useState(BRUSH_DEF);
  // v9: 힌트 텍스트 위치 = 로고 하단 + 32px (top 기준)
  const [hintTop, setHintTop] = useState<number | null>(null);
  // 로고 좌표를 렌더에 쓰려면 반드시 state여야 한다. ref(logoRect)만 읽으면 값이 바뀌어도
  // 리렌더가 일어나지 않아, 로고 이미지가 예전(때로는 0×0) 좌표에 그대로 남아 사라진다.
  // logoRect는 매 프레임 도는 드로잉 로직용으로 계속 두고, 렌더용으로 이 state를 함께 갱신한다.
  const [rect, setRect] = useState({ x: 0, y: 0, w: 0, h: 0 });

  // ── HAND MODE (웹캠 핸드 트래킹) ──────────────────────────────────────────
  const [handMode,   setHandMode]   = useState(false);
  const [handStatus, setHandStatus] = useState<"idle" | "loading" | "active" | "denied" | "error">("idle");
  const handDrawingRef = useRef(false);      // 검지 드로잉 on/off (로고 내부 여부로 결정)
  const handSmoothRef  = useRef<{ x: number; y: number; has: boolean }>({ x: 0, y: 0, has: false });
  // 핀치(엄지+검지)를 두 번 벌렸다 모으면 패턴 전환 — 사이클 상태머신
  const pinchCycleRef = useRef<{ phase: "closed" | "opened"; cycles: number; lastCycleT: number }>({ phase: "closed", cycles: 0, lastCycleT: 0 });
  const [dwellProgress, setDwellProgress] = useState(0); // COMPLETE 버튼 손가락 dwell-click 진행률(0~1)
  const dwellStartRef   = useRef<number | null>(null);
  const completeBtnRef  = useRef<HTMLButtonElement | null>(null);

  // ── 뜨개 사운드 — 드로잉 중에만 루프 재생 ─────────────────────────────────
  const knitAudioRef = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    const a = new Audio("/Main_Sound_01.mp3");
    a.loop = true;
    a.volume = 1.0;
    knitAudioRef.current = a;
    return () => { a.pause(); knitAudioRef.current = null; };
  }, []);
  const playKnit = () => { const a = knitAudioRef.current; if (a && a.paused) a.play().catch(() => {}); };
  const stopKnit = () => { const a = knitAudioRef.current; if (a && !a.paused) a.pause(); };

  // ── 스크롤 잠금 — 드로잉 완료(COMPLETE) 전에는 아래 섹션으로 스크롤 불가 ────
  useEffect(() => {
    document.body.style.overflow = isComplete ? "" : "hidden";
    return () => { document.body.style.overflow = ""; };
  }, [isComplete]);

  // startCompleted는 마운트 직후(홈이 sessionStorage를 읽은 뒤)에 켜지므로, 값 변화에도 맞춰준다.
  useEffect(() => {
    if (!startCompleted) return;
    completedRef.current = true; // 드로잉 입력 차단
    setIsComplete(true);
    setShowSlogan(true);
    setProgressOpacity(0);
  }, [startCompleted]);

  // ── 새로고침 시 항상 처음(로고 모션 → 뜨개 체험)부터 ──────────────────────
  // 브라우저는 기본적으로 새로고침 시 스크롤 위치를 복원한다. 모션 갤러리까지 내려간
  // 상태에서 새로고침하면 그 위치가 그대로 복원돼, 위에 있는 뜨개 체험을 건너뛴 것처럼 보인다.
  // 복원을 끄고 맨 위로 돌려놓는다.
  // 단, 상품 페이지에서 뒤로 돌아온 경우는 예외 — 홈이 갤러리로 스크롤시킬 참이라
  // 여기서 맨 위로 되돌리면 화면이 한 번 튀었다가 내려간다.
  // prop(startCompleted) 대신 표시를 직접 읽는 이유: 이 effect(자식)는 홈의 effect(부모)보다
  // 먼저 실행돼서, 이 시점엔 prop이 아직 false다. 표시는 아직 지워지기 전이라 여기서 읽힌다.
  useEffect(() => {
    let returning = false;
    try { returning = sessionStorage.getItem(RETURN_TO_GALLERY_KEY) === "1"; } catch {}
    const prev = history.scrollRestoration;
    if ("scrollRestoration" in history) history.scrollRestoration = "manual";
    if (!returning) window.scrollTo(0, 0);
    return () => {
      if ("scrollRestoration" in history) history.scrollRestoration = prev ?? "auto";
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── 레이아웃 계산 — outline 실제 비율 사용, fallback은 941/1672 ────────────
  const computeLogoRect = useCallback((vw: number, vh: number) => {
    const nat   = outlineNaturalRef.current;
    const ratio = nat ? nat.h / nat.w : OUTLINE_FALLBACK_RATIO;
    const w = Math.round(vw * 0.72);
    const h = Math.round(w * ratio);
    const x = Math.round((vw - w) / 2);
    const availH = vh - HEADER_H - 80;
    const y = HEADER_H + Math.max(0, Math.round((availH - h) / 2));
    return { x, y, w, h };
  }, []);

  // ── fill mask 구축 (Logo_White_Area.png → LOGO_W×LOGO_H, 픽셀 캐싱) ──────
  // v9 방식 유지: Logo_White_Area.png를 outline과 동일한 LOGO_W×LOGO_H 공간에 렌더
  const buildFillMask = useCallback((
    fillMaskImg: HTMLImageElement,
    lw: number, lh: number,
  ) => {
    const fc = fillMaskRef.current;
    // vw/vh가 아직 0인 초기 레이아웃 타이밍(리사이즈 직후 등)에는 스킵 — 다음 리사이즈/재시도에서 정상 크기로 다시 호출된다
    if (!fc || lw <= 0 || lh <= 0) return;
    fc.width = lw; fc.height = lh;
    const ctx = fc.getContext("2d")!;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, lw, lh);
    ctx.globalAlpha = 1.0;
    ctx.globalCompositeOperation = "source-over";
    ctx.drawImage(fillMaskImg, 0, 0, lw, lh);

    // R < 128인 픽셀(검정 배경)을 투명으로 변환 → source-in 클리핑 정상 작동
    const id = ctx.getImageData(0, 0, lw, lh);
    for (let i = 0; i < id.data.length; i += 4) {
      if (id.data[i] < 128) id.data[i + 3] = 0;
    }
    ctx.putImageData(id, 0, 0);

    // ★ 픽셀 배열 1회 캐싱 — isInsideLogo에서 배열 조회만 (getImageData 반복 없음)
    maskPixels.current = id.data;

    // 총 격자 셀 수 계산
    let total = 0;
    for (let gy = 0; gy < lh; gy += CELL)
      for (let gx = 0; gx < lw; gx += CELL) {
        const px = Math.min(Math.round(gx + CELL / 2), lw - 1);
        const py = Math.min(Math.round(gy + CELL / 2), lh - 1);
        const idx2 = (py * lw + px) * 4;
        if (id.data[idx2 + 3] > 10 && id.data[idx2] > 128) total++;
      }
    totalCells.current = Math.max(total, 1);
    maskReady.current = true;
    dirtyRef.current = true;
  }, []);

  // ── 패턴 pre-tile ──────────────────────────────────────────────────────────
  const buildTiledPatterns = useCallback((lw: number, lh: number) => {
    tiledPats.current = [];
    patsLoaded.current = 0;
    LINE_SRCS.forEach((src, i) => {
      const img = new window.Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        const tc = document.createElement("canvas");
        tc.width = lw; tc.height = lh;
        const ctx = tc.getContext("2d")!;
        ctx.imageSmoothingEnabled = false;
        const pw = img.naturalWidth, ph = img.naturalHeight;
        for (let row = 0; row < lh; row += ph)
          for (let col = 0; col < lw; col += pw)
            ctx.drawImage(img, col, row, pw, ph);
        tiledPats.current[i] = tc;
        patsLoaded.current++;
      };
      img.src = src;
    });
  }, []);

  // ── isInsideLogo — 캐싱 배열 O(1) 조회 ───────────────────────────────────
  const isInsideLogo = useCallback((sx: number, sy: number): boolean => {
    if (!maskPixels.current || !maskReady.current) return false;
    const { x, y, w, h } = logoRect.current;
    const lx = Math.round(sx - x), ly = Math.round(sy - y);
    if (lx < 0 || ly < 0 || lx >= w || ly >= h) return false;
    const idx = (ly * w + lx) * 4;
    const r = maskPixels.current[idx];
    const a = maskPixels.current[idx + 3];
    return a > 10 && r > 128;
  }, []);

  // ── revealBrush — isInsideLogo 1차 검증, NEVER clears ────────────────────
  const revealBrush = useCallback((sx: number, sy: number) => {
    if (!isInsideLogo(sx, sy)) return;
    dirtyRef.current = true;
    const ac = accumRef.current;
    if (!ac || patsLoaded.current < 1) return;
    const tiled = tiledPats.current[layerIdx.current];
    if (!tiled) return;

    const { x, y, w, h } = logoRect.current;
    const lx = sx - x, ly = sy - y;
    const r  = brushR.current;

    const ctx = ac.getContext("2d")!;
    ctx.save();
    ctx.globalAlpha = 1.0;
    ctx.globalCompositeOperation = "source-over";
    ctx.imageSmoothingEnabled = false;
    ctx.beginPath();
    ctx.arc(lx, ly, r, 0, Math.PI * 2);
    ctx.clip();
    ctx.globalAlpha = 1.0;
    ctx.drawImage(tiled, 0, 0, w, h);
    ctx.restore();
  }, [isInsideLogo]);

  // ── 채움 격자 마킹 ────────────────────────────────────────────────────────
  const markFilled = useCallback((sx: number, sy: number) => {
    if (!maskReady.current || !maskPixels.current) return;
    dirtyRef.current = true;
    dbgCount.current.filled++;
    const { x, y, w, h } = logoRect.current;
    const lx = sx - x, ly = sy - y;
    const r  = brushR.current;
    const gr = Math.ceil(r / CELL);
    const gcx = Math.floor(lx / CELL);
    const gcy = Math.floor(ly / CELL);
    for (let dy = -gr; dy <= gr; dy++) {
      for (let dx = -gr; dx <= gr; dx++) {
        if (dx * dx + dy * dy > gr * gr) continue;
        const gx = gcx + dx, gy = gcy + dy;
        const cx = gx * CELL + CELL / 2, cy = gy * CELL + CELL / 2;
        if (cx < 0 || cy < 0 || cx >= w || cy >= h) continue;
        const a = maskPixels.current[(Math.round(cy) * w + Math.round(cx)) * 4 + 3];
        if (a > 10) filledCells.current.add(`${gx},${gy}`);
      }
    }
  }, []);

  // ── compositeToMain ────────────────────────────────────────────────────────
  const compositeToMain = useCallback((mainCtx: CanvasRenderingContext2D) => {
    const ac = accumRef.current;
    const fc = fillMaskRef.current;
    const tc = tempRef.current;
    if (!ac || !fc || !tc || !maskReady.current) return;

    const { x, y, w, h } = logoRect.current;

    // 안전 체크
    if (tc.width !== w || tc.height !== h) { tc.width = w; tc.height = h; }

    const tctx = tc.getContext("2d")!;
    tctx.clearRect(0, 0, w, h);

    tctx.globalCompositeOperation = "source-over";
    tctx.globalAlpha = 1.0;
    tctx.drawImage(fc, 0, 0, w, h);       // Step1: fill mask

    tctx.globalCompositeOperation = "source-in";
    tctx.globalAlpha = 1.0;
    tctx.drawImage(ac, 0, 0, w, h);       // Step2: 클리핑

    tctx.globalCompositeOperation = "source-over";
    mainCtx.globalCompositeOperation = "source-over";
    mainCtx.globalAlpha = 1.0;
    mainCtx.drawImage(tc, x, y, w, h);   // Step3: 로고 위치에만 합성
  }, []);

  // ── 패턴 전환 ─────────────────────────────────────────────────────────────
  const nextPattern = useCallback(() => {
    layerIdx.current = (layerIdx.current + 1) % LINE_SRCS.length;
  }, []);

  const scheduleSwitch = useCallback(() => {
    if (patternTimer.current) clearTimeout(patternTimer.current);
    patternTimer.current = setTimeout(nextPattern, SWITCH_DELAY);
  }, [nextPattern]);

  // ── Init ─────────────────────────────────────────────────────────────────
  // v9: outline + fill mask 동시 로드 → 둘 다 완료된 후 init
  useEffect(() => {
    setMounted(true);
    const canvas = canvasRef.current!;

    // v9: devicePixelRatio 처리
    const DPR = window.devicePixelRatio || 1;
    dprRef.current = DPR;
    const vw = window.innerWidth, vh = window.innerHeight;
    canvas.width  = vw * DPR;
    canvas.height = vh * DPR;
    canvas.style.width  = vw + "px";
    canvas.style.height = vh + "px";
    const ctx = canvas.getContext("2d")!;
    ctx.scale(DPR, DPR);

    const initRect = computeLogoRect(vw, vh);
    logoRect.current = initRect;
    setRect(initRect);

    // 힌트 top 초기값 (outline 로드 전 fallback — outline onload에서 재계산됨)
    setHintTop(initRect.y + initRect.h - 10);

    // 오프스크린 캔버스 (LOGO_W × LOGO_H)
    const mk = () => document.createElement("canvas");
    const ac = mk(); ac.width = initRect.w; ac.height = initRect.h;
    const fc = mk(); fc.width = initRect.w; fc.height = initRect.h;
    const tc = mk(); tc.width = initRect.w; tc.height = initRect.h;
    accumRef.current    = ac;
    fillMaskRef.current = fc;
    tempRef.current     = tc;

    // outline + Logo_White_Area.png 동시 로드 → 둘 다 완료 후 init
    // outline onload: 실제 비율 저장 후 rect 재계산 (하드코딩 941/1672 제거)
    let outlineDone = false, maskDone = false;
    let fillMaskImgRef: HTMLImageElement | null = null;

    // 뷰포트가 아직 0인 타이밍에 걸리면 마스크를 만들 수 없어 드로잉이 아예 죽는다.
    // 그 경우 다음 프레임에 다시 시도해, 실제 크기가 잡히는 즉시 스스로 복구되게 한다.
    let retryRaf = 0;
    const tryInit = () => {
      if (!outlineDone || !maskDone || !fillMaskImgRef) return;
      const vw2 = window.innerWidth, vh2 = window.innerHeight;
      const r = computeLogoRect(vw2, vh2);
      if (r.w <= 0 || r.h <= 0) {
        retryRaf = requestAnimationFrame(tryInit);
        return;
      }
      logoRect.current = r;
      setHintTop(r.y + r.h - 10);
      setRect(r);              // 새 좌표로 로고 이미지를 반드시 다시 그리게 한다

      // 마운트 시점에 뷰포트가 0이었다면 메인 캔버스도 0으로 남아 있으므로 여기서 같이 맞춘다
      const DPR2 = window.devicePixelRatio || 1;
      dprRef.current = DPR2;
      canvas.width  = vw2 * DPR2;
      canvas.height = vh2 * DPR2;
      canvas.style.width  = vw2 + "px";
      canvas.style.height = vh2 + "px";
      canvas.getContext("2d")!.scale(DPR2, DPR2);

      [accumRef.current!, fillMaskRef.current!, tempRef.current!]
        .forEach(c => { c.width = r.w; c.height = r.h; });
      buildFillMask(fillMaskImgRef, r.w, r.h);
      buildTiledPatterns(r.w, r.h);
    };

    const outlineLoader = new window.Image();
    outlineLoader.crossOrigin = "anonymous";
    outlineLoader.onload = () => {
      // ★ 실제 비율 저장 (하드코딩 제거)
      outlineNaturalRef.current = {
        w: outlineLoader.naturalWidth,
        h: outlineLoader.naturalHeight,
      };
      outlineDone = true;
      // rect 재계산·캔버스 리사이즈·마스크 생성은 모두 tryInit이 한다
      tryInit();
    };
    outlineLoader.src = "/logo-outline.png";

    const maskLoader = new window.Image();
    maskLoader.crossOrigin = "anonymous";
    maskLoader.onload = () => {
      fillMaskImgRef = maskLoader;
      maskDone = true;
      tryInit();
    };
    maskLoader.src = "/Logo_White_Final.png";

    // Resize
    const onResize = () => {
      dirtyRef.current = true;
      const vw2 = window.innerWidth, vh2 = window.innerHeight;
      // 모바일에서 주소창 표시/숨김 등으로 순간적으로 0이 찍히는 경우 — 무시하고 다음 리사이즈를 기다린다
      if (vw2 <= 0 || vh2 <= 0) return;
      const DPR2 = window.devicePixelRatio || 1;
      dprRef.current = DPR2;
      canvas.width  = vw2 * DPR2;
      canvas.height = vh2 * DPR2;
      canvas.style.width  = vw2 + "px";
      canvas.style.height = vh2 + "px";
      const ctx2 = canvas.getContext("2d")!;
      ctx2.scale(DPR2, DPR2);

      const r = computeLogoRect(vw2, vh2);
      logoRect.current = r;
      setHintTop(r.y + r.h - 10);
      setRect(r);

      [accumRef.current!, fillMaskRef.current!, tempRef.current!]
        .forEach(c => { c.width = r.w; c.height = r.h; });
      maskReady.current  = false;
      maskPixels.current = null;
      filledCells.current.clear();

      if (fillMaskImgRef) buildFillMask(fillMaskImgRef, r.w, r.h);
      buildTiledPatterns(r.w, r.h);
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      if (retryRaf) cancelAnimationFrame(retryRaf);
    };
  }, [computeLogoRect, buildFillMask, buildTiledPatterns]);

  // ── Render loop ───────────────────────────────────────────────────────────
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const render = () => {
      // 새로 그릴 점도 없고 바뀐 것도 없으면 이번 프레임은 건너뛴다.
      // (예전엔 완성 후 아래 갤러리를 보는 동안에도 매 프레임 전체를 다시 그려 사이트 전체가 무거웠다)
      const hasPending = pendingX.current !== null && pendingY.current !== null && isDrawing.current;
      if (!dirtyRef.current && !hasPending) {
        rafRef.current = requestAnimationFrame(render);
        return;
      }
      dirtyRef.current = false;
      const ctx = canvas.getContext("2d")!;

      // DPR scale이 매 frame 보존되지 않으므로 매번 setTransform 적용
      const DPR = dprRef.current;
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);

      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1.0;
      ctx.imageSmoothingEnabled = false;

      // 검정 배경
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, canvas.width / DPR, canvas.height / DPR);

      // pendingDraw 처리 (RAF 내에서만 드로잉)
      const px = pendingX.current, py = pendingY.current;
      if (px !== null && py !== null && isDrawing.current && !completedRef.current) {
        revealBrush(px, py);
        markFilled(px, py);

        // 진행 바는 0.5% 단위로만 갱신 — 매 프레임 상태를 바꾸면 그때마다 전체가 다시 렌더링된다
        const newRatio = filledCells.current.size / totalCells.current;
        if (Math.abs(newRatio - lastRatioRef.current) >= 0.005 || newRatio >= 1) {
          lastRatioRef.current = newRatio;
          setFillRatio(newRatio);
        }

        // 자동 완성 제거 — 사용자가 완료 버튼으로 직접 완성
        pendingX.current = null;
        pendingY.current = null;
      }

      // 패턴 합성 (fill mask 안쪽만)
      compositeToMain(ctx);

      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1.0;

      rafRef.current = requestAnimationFrame(render);
    };

    rafRef.current = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafRef.current);
  }, [revealBrush, markFilled, compositeToMain]);

  // ── 완료 버튼 핸들러 ──────────────────────────────────────────────────────
  const handleComplete = useCallback(() => {
    if (completedRef.current) return;
    completedRef.current = true;
    isDrawing.current = false;
    const a = knitAudioRef.current; if (a) a.pause();
    setIsComplete(true);
  }, []);

  // ── 저장 핸들러 — 오프스크린 캔버스로 직접 합성 후 PNG 다운로드 ──
  const handleSave = useCallback(() => {
    const mainCanvas = canvasRef.current;
    const ac = accumRef.current;
    const fc = fillMaskRef.current;
    if (!mainCanvas || !ac || !fc) return;

    const DPR = dprRef.current;
    const { x, y, w, h } = logoRect.current;
    const cssW = mainCanvas.width / DPR;
    const cssH = mainCanvas.height / DPR;

    // ── Step 1: fill mask + accum 합성 → knitCanvas (로고 크기) ──
    const knitCanvas = document.createElement("canvas");
    knitCanvas.width  = w;
    knitCanvas.height = h;
    const kctx = knitCanvas.getContext("2d")!;
    kctx.clearRect(0, 0, w, h);
    kctx.globalCompositeOperation = "source-over";
    kctx.drawImage(fc, 0, 0, w, h);          // fill mask
    kctx.globalCompositeOperation = "source-in";
    kctx.drawImage(ac, 0, 0, w, h);          // 뜨개 패턴 클리핑

    // ── Step 2: 저장 캔버스에 순서대로 합성 ──
    const saveCanvas = document.createElement("canvas");
    saveCanvas.width  = cssW;
    saveCanvas.height = cssH;
    const sctx = saveCanvas.getContext("2d")!;

    // 검정 배경
    sctx.fillStyle = "#000000";
    sctx.fillRect(0, 0, cssW, cssH);

    // 뜨개 패턴 (로고 위치에)
    sctx.drawImage(knitCanvas, x, y, w, h);

    // 핑크 아웃라인 — screen 블렌드 모드로 합성 (HTML img와 동일 렌더링)
    const outlineImg = new Image();
    outlineImg.onload = () => {
      sctx.globalCompositeOperation = "screen";
      sctx.drawImage(outlineImg, x, y, w, h);
      sctx.globalCompositeOperation = "source-over";
      const link = document.createElement("a");
      link.download = "my-moltype-knit.png";
      link.href = saveCanvas.toDataURL("image/png");
      link.click();
    };
    outlineImg.src = "/logo-outline.png";
  }, []);

  // ── 완성 연출 (v10: 털 로고 전환 없음 — 아웃라인+패턴 그대로 유지, 슬로건만) ──
  useEffect(() => {
    if (!isComplete) return;
    // outline, canvas, 패턴 모두 그대로 유지
    // 600ms 후 프로그레스바 → 슬로건만 등장
    setTimeout(() => {
      setProgressOpacity(0);
      setTimeout(() => setShowSlogan(true), 400);
    }, 600);
  }, [isComplete]);

  // ── 이벤트 핸들러 ─────────────────────────────────────────────────────────
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    document.body.style.overscrollBehavior = "none";

    const onMouseDown = (e: MouseEvent) => {
      dbgCount.current.down++;
      if (completedRef.current) return;
      e.preventDefault();
      isDrawing.current = true;
      prevPt.current = { x: e.clientX, y: e.clientY };
      playKnit();
    };

    const onMouseMove = (e: MouseEvent) => {
      e.preventDefault();
      const sx = e.clientX, sy = e.clientY;
      dbgCount.current.move++;
      if (isDrawing.current) {
        dbgCount.current.moveDrawing++;
        if (isInsideLogo(sx, sy)) dbgCount.current.inside++;
      }
      setCursorPos({ x: sx, y: sy });
      setCursorInside(isInsideLogo(sx, sy));

      if (!isDrawing.current || completedRef.current) return;

      if (!hasStartedRef.current) {
        hasStartedRef.current = true;
        setHasStarted(true);
      }

      const prev = prevPt.current;
      const dist = Math.hypot(sx - prev.x, sy - prev.y);
      if (dist >= 3) {
        const r     = brushR.current;
        const steps = Math.max(1, Math.floor(dist / (r * 0.4)));
        for (let i = 1; i < steps; i++) {
          const t  = i / steps;
          const ix = prev.x + (sx - prev.x) * t;
          const iy = prev.y + (sy - prev.y) * t;
          if (isInsideLogo(ix, iy)) {
            revealBrush(ix, iy);
            markFilled(ix, iy);
          }
        }
        prevPt.current = { x: sx, y: sy };
      }

      if (isInsideLogo(sx, sy)) {
        pendingX.current = sx;
        pendingY.current = sy;
      }

      scheduleSwitch();
    };

    const onMouseUp = () => {
      if (!isDrawing.current) return;
      isDrawing.current = false;
      stopKnit();
      if (patternTimer.current) clearTimeout(patternTimer.current);
      nextPattern();
    };

    const onMouseLeave = () => setCursorInside(false);

    // Touch
    const onTouchStart = (e: TouchEvent) => {
      if (completedRef.current) return;
      e.preventDefault();
      const t = e.touches[0];
      isDrawing.current = true;
      prevPt.current = { x: t.clientX, y: t.clientY };
      playKnit();
    };

    const onTouchMove = (e: TouchEvent) => {
      if (completedRef.current) return; // 완료 후엔 기본 스크롤 허용
      e.preventDefault();
      if (!isDrawing.current) return;
      const t = e.touches[0];
      const sx = t.clientX, sy = t.clientY;

      if (!hasStartedRef.current) {
        hasStartedRef.current = true;
        setHasStarted(true);
      }

      const prev = prevPt.current;
      const dist = Math.hypot(sx - prev.x, sy - prev.y);
      if (dist >= 3) {
        const r     = brushR.current;
        const steps = Math.max(1, Math.floor(dist / (r * 0.4)));
        for (let i = 1; i < steps; i++) {
          const frac = i / steps;
          const ix = prev.x + (sx - prev.x) * frac;
          const iy = prev.y + (sy - prev.y) * frac;
          if (isInsideLogo(ix, iy)) { revealBrush(ix, iy); markFilled(ix, iy); }
        }
        prevPt.current = { x: sx, y: sy };
      }

      if (isInsideLogo(sx, sy)) { pendingX.current = sx; pendingY.current = sy; }
      scheduleSwitch();
    };

    const onTouchEnd = (e: TouchEvent) => {
      e.preventDefault();
      isDrawing.current = false;
      stopKnit();
      if (patternTimer.current) clearTimeout(patternTimer.current);
      nextPattern();
    };

    // Wheel — 브러시 크기 (완료 후엔 페이지 스크롤에 양보)
    const onWheel = (e: WheelEvent) => {
      if (completedRef.current) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? BRUSH_STEP : -BRUSH_STEP;
      brushR.current = Math.min(BRUSH_MAX, Math.max(BRUSH_MIN, brushR.current + delta));
      setBrushVis(brushR.current);
    };

    canvas.addEventListener("mousedown",  onMouseDown);
    canvas.addEventListener("mousemove",  onMouseMove);
    canvas.addEventListener("mouseup",    onMouseUp);
    // 캔버스 밖(버튼 위 등)에서 손을 떼도 그리기를 끝낸다
    window.addEventListener("mouseup",    onMouseUp);
    canvas.addEventListener("mouseleave", onMouseLeave);
    canvas.addEventListener("touchstart", onTouchStart, { passive: false });
    canvas.addEventListener("touchmove",  onTouchMove,  { passive: false });
    canvas.addEventListener("touchend",   onTouchEnd,   { passive: false });
    window.addEventListener("wheel",      onWheel,      { passive: false });

    return () => {
      canvas.removeEventListener("mousedown",  onMouseDown);
      canvas.removeEventListener("mousemove",  onMouseMove);
      canvas.removeEventListener("mouseup",    onMouseUp);
      window.removeEventListener("mouseup",    onMouseUp);
      canvas.removeEventListener("mouseleave", onMouseLeave);
      canvas.removeEventListener("touchstart", onTouchStart);
      canvas.removeEventListener("touchmove",  onTouchMove);
      canvas.removeEventListener("touchend",   onTouchEnd);
      window.removeEventListener("wheel",      onWheel);
    };
  }, [isInsideLogo, revealBrush, markFilled, scheduleSwitch, nextPattern]);

  // ── HAND MODE — 웹캠 핸드 트래킹으로 드로잉 (검지=커서, 핀치=그리기, 손 거리=브러시 크기) ──
  useEffect(() => {
    if (!handMode) return;
    let running = true;
    let raf = 0;
    let landmarker: { detectForVideo: (v: HTMLVideoElement, t: number) => { landmarks: { x: number; y: number; z: number }[][] } } | null = null;
    let video: HTMLVideoElement | null = null;
    let stream: MediaStream | null = null;

    const start = async () => {
      try {
        setHandStatus("loading");
        // MediaPipe tasks-vision — 토글 시에만 동적 로드 (별도 청크로 코드 스플리팅)
        const vision = await import("@mediapipe/tasks-vision");
        const fileset = await vision.FilesetResolver.forVisionTasks(
          "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm"
        );
        landmarker = await vision.HandLandmarker.createFromOptions(fileset, {
          baseOptions: {
            modelAssetPath: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
            delegate: "GPU",
          },
          numHands: 1,
          runningMode: "VIDEO",
        });

        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: 640, height: 480 } });
        video = document.createElement("video");
        video.srcObject = stream;
        video.playsInline = true;
        video.muted = true;
        await video.play();
        if (!running) return;
        setHandStatus("active");
        loop();
      } catch (err) {
        const denied = err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "SecurityError");
        setHandStatus(denied ? "denied" : "error");
        setHandMode(false);
      }
    };

    const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

    const DWELL_MS = 700; // COMPLETE 버튼 위에 검지를 얼마나 머무르면 발동시킬지

    const loop = () => {
      if (!running) return;
      if (video && landmarker && video.readyState >= 2) {
        let res: { landmarks: { x: number; y: number; z: number }[][] } | null = null;
        try { res = landmarker.detectForVideo(video, performance.now()); } catch { /* skip frame */ }
        const lm = res?.landmarks?.[0];
        if (lm && !completedRef.current) {
          const tip   = lm[8];   // 검지 끝
          const thumb = lm[4];   // 엄지 끝

          // 좌우 반전(거울) + 화면 좌표
          const nx = 1 - tip.x;
          const sx = nx * window.innerWidth;
          const sy = tip.y * window.innerHeight;

          // 스무딩 (지터 제거)
          const sm = handSmoothRef.current;
          if (!sm.has) { sm.x = sx; sm.y = sy; sm.has = true; }
          else { sm.x += (sx - sm.x) * 0.4; sm.y += (sy - sm.y) * 0.4; }
          const cx = sm.x, cy = sm.y;

          // 커서 UI
          setCursorPos({ x: cx, y: cy });
          const inside = isInsideLogo(cx, cy);
          setCursorInside(inside);

          // 엄지+검지 간격 = 브러시 크기 (항상 갱신 — 그리는 중에도 벌리면 커짐)
          const pinch = dist(thumb, tip);
          const bt = Math.max(0, Math.min(1, (pinch - 0.05) / (0.28 - 0.05)));
          brushR.current = BRUSH_MIN + bt * (BRUSH_MAX - BRUSH_MIN);
          setBrushVis(brushR.current);

          // 검지 하나만으로 드로잉 — 로고 내부에 있으면 그린다
          const drawing = inside;

          if (drawing) {
            if (!handDrawingRef.current) {
              handDrawingRef.current = true;
              isDrawing.current = true;
              prevPt.current = { x: cx, y: cy };
              playKnit();
            }
            if (!hasStartedRef.current) { hasStartedRef.current = true; setHasStarted(true); }
            const prev = prevPt.current;
            const d = Math.hypot(cx - prev.x, cy - prev.y);
            if (d >= 3) {
              const r = brushR.current;
              const steps = Math.max(1, Math.floor(d / (r * 0.4)));
              for (let i = 1; i < steps; i++) {
                const t = i / steps;
                const ix = prev.x + (cx - prev.x) * t;
                const iy = prev.y + (cy - prev.y) * t;
                if (isInsideLogo(ix, iy)) { revealBrush(ix, iy); markFilled(ix, iy); }
              }
              revealBrush(cx, cy); markFilled(cx, cy);
              prevPt.current = { x: cx, y: cy };
            }
            pendingX.current = cx; pendingY.current = cy;
            scheduleSwitch();
          } else if (handDrawingRef.current) {
            handDrawingRef.current = false;
            isDrawing.current = false;
            stopKnit();
          }

          // 핀치를 두 번 벌렸다 모으면(open→close ×2) 브러시 패턴 전환
          // 히스테리시스: 벌림 0.16 이상 / 모임 0.055 이하로 임계값을 다르게 둬 떨림에 안정적
          {
            const pc = pinchCycleRef.current;
            const now = performance.now();
            if (pc.cycles > 0 && now - pc.lastCycleT > 1600) { pc.cycles = 0; pc.phase = "closed"; }

            if (pc.phase === "closed" && pinch > 0.16) {
              pc.phase = "opened";
            } else if (pc.phase === "opened" && pinch < 0.055) {
              pc.phase = "closed";
              pc.cycles += 1;
              pc.lastCycleT = now;
              if (pc.cycles >= 2) {
                pc.cycles = 0;
                nextPattern();
              }
            }
          }

          // COMPLETE 버튼 dwell-click — 검지가 버튼 위에 머무르면 진행률이 차오르다 자동 발동
          // 버튼 자체는 작아서(높이 36px) 히트 영역을 넉넉히 패딩(50px)해 감지 안정성을 높인다
          const btn = completeBtnRef.current;
          if (btn) {
            const r = btn.getBoundingClientRect();
            const pad = 50;
            const overBtn = r.width > 0 && cx >= r.left - pad && cx <= r.right + pad && cy >= r.top - pad && cy <= r.bottom + pad;
            if (overBtn) {
              if (dwellStartRef.current === null) dwellStartRef.current = performance.now();
              const elapsed = performance.now() - dwellStartRef.current;
              setDwellProgress(Math.min(1, elapsed / DWELL_MS));
              if (elapsed >= DWELL_MS) {
                dwellStartRef.current = null;
                setDwellProgress(0);
                handleComplete();
              }
            } else {
              dwellStartRef.current = null;
              setDwellProgress(0);
            }
          }
        } else {
          handSmoothRef.current.has = false;
          pinchCycleRef.current.cycles = 0;
          pinchCycleRef.current.phase = "closed";
          dwellStartRef.current = null;
          setDwellProgress(0);
          if (handDrawingRef.current) {
            handDrawingRef.current = false;
            isDrawing.current = false;
            stopKnit();
          }
        }
      }
      raf = requestAnimationFrame(loop);
    };

    start();

    return () => {
      running = false;
      if (raf) cancelAnimationFrame(raf);
      handDrawingRef.current = false;
      isDrawing.current = false;
      handSmoothRef.current.has = false;
      dwellStartRef.current = null;
      setDwellProgress(0);
      stopKnit();
      if (stream) stream.getTracks().forEach((t) => t.stop());
      setHandStatus((s) => (s === "denied" || s === "error" ? s : "idle"));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handMode, isInsideLogo, revealBrush, markFilled, scheduleSwitch, nextPattern, handleComplete]);

  // ── Derived ───────────────────────────────────────────────────────────────
  const { x: lx, y: ly, w: lw, h: lh } = rect;
  const stitchCount = Math.round(fillRatio * 100);
  const brushDia    = brushVis * 2;

  // ── 진단 모드 (?debug=1) — Safari 등 특정 브라우저에서 뜨개가 안 될 때 원인을 화면에 표시한다.
  //    일반 방문자에게는 보이지 않는다. 마우스 이동마다 다시 렌더링하지 않도록 0.3초마다 ref를 읽는다.
  const [debugOn, setDebugOn] = useState(false);
  const [debugText, setDebugText] = useState("");
  const lastEvtRef = useRef("-");
  const errorsRef = useRef<string[]>([]);
  useEffect(() => {
    if (!new URLSearchParams(window.location.search).has("debug")) return;
    setDebugOn(true);
    const onAny = (e: MouseEvent | PointerEvent) => {
      const t = e.target as HTMLElement;
      const tag = t?.tagName?.toLowerCase() + (t?.id ? "#" + t.id : "");
      lastEvtRef.current = `${e.type} @${tag} (${e.clientX},${e.clientY}) inside=${isInsideLogo(e.clientX, e.clientY)}`;
    };
    const onErr = (ev: ErrorEvent) => { errorsRef.current.push(ev.message); };
    const onRej = (ev: PromiseRejectionEvent) => { errorsRef.current.push("promise: " + String(ev.reason)); };
    ["mousedown", "mouseup", "pointerdown"].forEach((t) => window.addEventListener(t, onAny as EventListener, true));
    window.addEventListener("error", onErr);
    window.addEventListener("unhandledrejection", onRej);
    const id = setInterval(() => {
      const { x, y, w, h } = logoRect.current;
      const mp = maskPixels.current;
      // 로고 마스크 안에 실제로 '안쪽' 픽셀이 몇 개나 잡혔는지 표본 조사
      let insideSamples = 0, samples = 0;
      if (mp && w > 0 && h > 0) {
        for (let yy = 0; yy < h; yy += 8) for (let xx = 0; xx < w; xx += 8) {
          samples++;
          const i = (yy * w + xx) * 4;
          if (mp[i + 3] > 10 && mp[i] > 128) insideSamples++;
        }
      }
      setDebugText([
        navigator.userAgent.replace(/^.*\) /, ""),
        `dpr=${window.devicePixelRatio} view=${window.innerWidth}x${window.innerHeight}`,
        `logoRect x=${x} y=${y} w=${w} h=${h}`,
        `maskReady=${maskReady.current} maskLen=${mp ? mp.length : 0} (기대값 ${w * h * 4})`,
        `마스크 안쪽 표본 ${insideSamples}/${samples}`,
        `패턴 로드 ${patsLoaded.current}/${LINE_SRCS.length}  tiled=${tiledPats.current.filter(Boolean).length}`,
        `채운 칸 ${filledCells.current.size}/${totalCells.current}  drawing=${isDrawing.current}`,
        `입력 횟수 — 캔버스누름 ${dbgCount.current.down} / 이동 ${dbgCount.current.move} / 그리는중이동 ${dbgCount.current.moveDrawing} / 안쪽판정 ${dbgCount.current.inside} / 채움호출 ${dbgCount.current.filled}`,
        `마지막 입력: ${lastEvtRef.current}`,
        `오류: ${errorsRef.current.slice(-3).join(" | ") || "없음"}`,
      ].join("\n"));
    }, 300);
    return () => {
      clearInterval(id);
      ["mousedown", "mouseup", "pointerdown"].forEach((t) => window.removeEventListener(t, onAny as EventListener, true));
      window.removeEventListener("error", onErr);
      window.removeEventListener("unhandledrejection", onRej);
    };
  }, [isInsideLogo]);

  return (
    <div style={{
      position: "relative", width: "100%", height: "100vh", backgroundColor: "#000",
      overflow: "hidden", cursor: isComplete ? "auto" : "none",
    }}>

      {debugOn && (
        <pre style={{
          position: "fixed", left: 12, top: HEADER_H + 12, zIndex: 20000,
          margin: 0, padding: "10px 12px", maxWidth: "46vw",
          background: "rgba(0,0,0,0.85)", color: "#7CFFB2",
          border: "1px solid rgba(124,255,178,0.5)", borderRadius: 4,
          font: "11px/1.5 Menlo, monospace", whiteSpace: "pre-wrap", pointerEvents: "none",
        }}>
          {"[MOLTYPE 진단 모드]\n" + debugText}
        </pre>
      )}

      {/* ── Drawing canvas ──────────────────────────────────────────────── */}
      <canvas
        ref={canvasRef}
        style={{
          position: "absolute", inset: 0, display: "block",
          userSelect: "none", WebkitUserSelect: "none",
          pointerEvents: isComplete ? "none" : "auto",
        }}
      />

      {/* ── 로고 이미지 레이어 ──────────────────────────────────────────── */}
      {/* v8: Logo_ref_2~5 완전 제거 — outline/fur 두 img의 opacity 크로스페이드만 */}
      {/* v9: 두 이미지 모두 동일한 lx/ly/lw/lh (logo-outline.png 비율 기준) */}
      {mounted && (
        <div style={{
          position: "absolute",
          left: lx, top: ly,
          width: lw, height: lh,
          pointerEvents: "none",
        }}>
          {/* 1. outline — 항상 보임, 완성 시 fadeout */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {/* 배경이 투명한 윤곽선을 쓴다. 예전엔 검은 배경이 칠해진 logo-outline.png에
              mix-blend-mode: screen을 걸어 검정을 지웠는데, Safari 17은 캔버스 위에서 이 블렌드를
              제대로 처리하지 못해 검은 배경이 뜨개 캔버스를 그대로 덮었다(계산은 되는데 화면엔 안 보임). */}
          <img
            src="/logo-outline-alpha.png"
            alt="MOLTYPE"
            draggable={false}
            style={{
              position:     "absolute", top: 0, left: 0,
              width: "100%", height: "100%",
            }}
          />

          {/* v10: 털 로고 전환 제거 — 완성 시 아웃라인+패턴 그대로 유지 */}
        </div>
      )}

      {/* ── Header ──────────────────────────────────────────────────────── */}
      {/* FlashIntro(z-index 10000)가 이 컴포넌트와 같은 루트 스태킹 컨텍스트에서
          겹치므로, 인트로 모션이 재생되는 동안에도 헤더가 가려지지 않도록
          그보다 높은 z-index를 준다. */}
      <div style={{ position: "relative", zIndex: 10050, cursor: "auto" }}>
        <Header />
      </div>

      {/* ── 커스텀 브러시 커서 — 완성 후 숨김 ──────────────────────────── */}
      {mounted && !isComplete && (
        <div ref={cursorElRef} style={{
          position:      "absolute",
          left:          0,
          top:           0,
          transform:     `translate(${cursorPosRef.current.x}px, ${cursorPosRef.current.y}px)`,
          willChange:    "transform",
          width:         brushDia,
          height:        brushDia,
          marginLeft:    -brushVis,
          marginTop:     -brushVis,
          border:        cursorInside
            ? "1.5px solid rgba(247,125,166,1)"
            : "1.5px solid rgba(247,125,166,0.38)",
          borderRadius:  "50%",
          background:    cursorInside ? "rgba(247,125,166,0.07)" : "transparent",
          pointerEvents: "none",
          zIndex:        999,
          transition:    "width 0.12s ease, height 0.12s ease, border-color 0.18s ease",
        }} />
      )}

      {/* ── UI 오버레이 ─────────────────────────────────────────────────── */}
      <motion.div
        initial={{ opacity: 0 }}
        animate={mounted ? { opacity: 1 } : {}}
        transition={{ duration: 0.5 }}
        style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 20 }}
      >
        {/* 힌트 텍스트 — DRAW TO KNIT + 부제 + 브러시 안내 한 블록 */}
        <AnimatePresence>
          {!hasStarted && !isComplete && (
            <motion.div
              key="hint"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6, transition: { duration: 0.4 } }}
              transition={{ duration: 0.6, delay: 0.4 }}
              style={{
                position:      "absolute",
                top:           hintTop !== null ? `calc(${hintTop}px - 56px)` : "auto",
                bottom:        hintTop !== null ? "auto" : 120,
                left: 0, right: 0,
                display:       "flex",
                flexDirection: "column",
                alignItems:    "center",
                gap:           "4px",
                textAlign:     "center",
                pointerEvents: "none",
              }}
            >
              <span style={{
                fontFamily:    "'Univers Condensed','Arial Narrow',sans-serif",
                fontWeight:    700, fontSize: "clamp(14px,1.8vw,22px)",
                letterSpacing: "-0.01em", textTransform: "uppercase", color: "#ffffff",
              }}>
                DRAW TO KNIT
              </span>
              <span style={{
                fontFamily: "'Pretendard Variable', Pretendard, sans-serif",
                fontSize:   "clamp(11px,1.1vw,15px)",
                color:      "rgba(255,255,255,0.55)", letterSpacing: "-0.02em",
              }}>
                클릭+드래그로 나만의 뜨개를 완성해보세요
              </span>
              <span style={{
                fontFamily:    "'Pretendard Variable', Pretendard, sans-serif",
                fontSize:      "clamp(10px,0.9vw,12px)",
                color:         "rgba(255,255,255,0.35)",
                letterSpacing: "-0.01em",
                marginTop:     "0px",
              }}>
                스크롤로 브러시 크기 조절
              </span>
            </motion.div>
          )}
        </AnimatePresence>

        {/* 프로그레스바 */}
        <AnimatePresence>
          {hasStarted && !showSlogan && (
            <motion.div
              key="progress"
              initial={{ opacity: 0 }}
              animate={{ opacity: progressOpacity }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.6 }}
              style={{
                position:      "absolute",
                bottom:        56,
                left: 0, right: 0,
                display:       "flex",
                flexDirection: "column",
                alignItems:    "center",
                gap:           "12px",
                pointerEvents: "none",
              }}
            >
              <div style={{
                // 좌하단 HAND MODE·우하단 COMPLETE 버튼과 겹치지 않게 양옆을 비운다
                // (75vw로 두면 1024px 화면에서 HAND MODE 밑으로 31px 들어갔다)
                width: "min(75vw, calc(100vw - 440px))", height: 4,
                backgroundColor: "rgba(255,255,255,0.25)",
                borderRadius: 2, overflow: "hidden",
              }}>
                <motion.div
                  animate={{ width: `${Math.min(fillRatio * 100, 100)}%` }}
                  transition={{ duration: 0.25, ease: "easeOut" }}
                  style={{ height: "100%", backgroundColor: "#F77DA6", borderRadius: 2 }}
                />
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* 슬로건 */}
        <AnimatePresence>
          {showSlogan && (
            <motion.div
              key="slogan"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 1.2, ease: "easeOut" }}
              style={{
                position: "absolute", bottom: 56,
                left: 0, right: 0,
                textAlign: "center", pointerEvents: "none",
              }}
            >
              <p style={{
                fontFamily:    "'Univers Condensed','Arial Narrow',sans-serif",
                fontWeight:    700, fontSize: "clamp(13px,1.6vw,22px)",
                letterSpacing: "0.01em", textTransform: "uppercase",
                color: "#ffffff", margin: 0, whiteSpace: "nowrap",
              }}>
                THE LAST STITCH IS ALWAYS YOURS.
              </p>
              {/* 스크롤 유도 — 완료 후 아래 룩 캐러셀 섹션 안내 */}
              <motion.p
                initial={{ opacity: 0 }}
                animate={{ opacity: [0.3, 0.8, 0.3] }}
                transition={{ duration: 2, repeat: Infinity, ease: "easeInOut", delay: 1.2 }}
                style={{
                  fontFamily: "'Pretendard Variable', Pretendard, sans-serif",
                  fontSize: "10px", letterSpacing: "0.22em",
                  textTransform: "uppercase", color: "rgba(255,255,255,0.6)",
                  margin: "14px 0 0",
                }}
              >
                Scroll to Explore ↓
              </motion.p>
            </motion.div>
          )}
        </AnimatePresence>

      </motion.div>

      {/* 건너뛰기 — 재방문자나 뜨개 체험을 건너뛰고 싶은 사람을 위한 출구.
          누르면 완료 처리되어 스크롤 잠금이 풀린다.
          안내 문구 레이어(pointer-events: none) 안에 두면 클릭이 뒤의 뜨개 캔버스로 빠져나가
          눌리지 않는다. 그래서 HAND MODE·COMPLETE 버튼과 같은 층에 둔다. */}
      <AnimatePresence>
        {!isComplete && (
          <motion.button
            key="skip"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.4, delay: 1.2 }}
            onClick={handleComplete}
            // 뜨개를 그리던 채로 와서 SKIP 위에서 손을 떼면 click이 SKIP으로 오지 않는다
            // (누른 곳=캔버스, 뗀 곳=SKIP이 달라 공통 부모로 감). 손을 뗄 때도 받는다.
            onPointerUp={handleComplete}
            style={{
              // 우상단(헤더 바로 아래) — 하단은 HAND MODE·COMPLETE·저장 버튼이 쓰고 있어
              // 뜨개를 진행하면 COMPLETE와 겹쳤다.
              position: "absolute", top: HEADER_H + 24, right: 32,
              background: "none", border: "none", cursor: "pointer",
              // 실제로 불러오는 웹폰트 이름은 "Pretendard Variable" — "Pretendard"만 쓰면
              // 로컬에 설치된 컴퓨터에서만 맞게 보인다.
              fontFamily: "'Pretendard Variable', Pretendard, sans-serif",
              fontSize: "11px", fontWeight: 500, letterSpacing: "0.16em",
              textTransform: "uppercase", color: "rgba(255,255,255,0.55)",
              // 글자가 작아 누르기 어려워서 클릭 영역을 넉넉히 잡는다
              padding: "12px 14px", margin: "-4px -10px 0 0", zIndex: 30,
              pointerEvents: "auto",
            }}
          >
            Skip →
          </motion.button>
        )}
      </AnimatePresence>

      {/* ── HAND MODE 토글 — 좌측 하단 ─────────────────────────────────────── */}
      {mounted && !isComplete && (
        <button
          onClick={() => { if (handMode) setHandMode(false); else { setHandStatus("loading"); setHandMode(true); } }}
          style={{
            position: "absolute", bottom: 32, left: 32,
            height: 44, padding: "0 18px",
            background: handMode ? "#F77DA6" : "rgba(255,255,255,0.08)",
            border: handMode ? "1px solid #F77DA6" : "1px solid rgba(255,255,255,0.3)",
            borderRadius: "22px",
            display: "flex", alignItems: "center", gap: "9px",
            cursor: "pointer", color: "#ffffff",
            fontFamily: "'Univers Condensed','Arial Narrow',sans-serif",
            fontWeight: 700, fontSize: "13px", letterSpacing: "0.02em", textTransform: "uppercase",
            zIndex: 1000, whiteSpace: "nowrap",
            transition: "all 0.2s",
          }}
          title="웹캠으로 손 동작 인식 (엄지+검지 핀치로 그리기)"
        >
          <span style={{ fontSize: "16px", lineHeight: 1 }}>✋</span>
          {handMode
            ? (handStatus === "loading" ? "LOADING…" : "HAND MODE ON")
            : "HAND MODE"}
        </button>
      )}

      {/* HAND MODE 안내 / 오류 메시지 */}
      <AnimatePresence>
        {handMode && !isComplete && (handStatus === "loading" || handStatus === "active") && (
          <motion.div
            key="hand-hint"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            style={{
              position: "absolute", bottom: 86, left: 32,
              maxWidth: 340, pointerEvents: "none", zIndex: 1000,
              fontFamily: "'SUIT','Pretendard',sans-serif", fontWeight: 500, fontSize: "12px", lineHeight: 1.5,
              color: "rgba(255,255,255,0.75)", letterSpacing: "-0.01em",
            }}
          >
            {handStatus === "loading"
              ? "카메라와 손 인식 모델을 불러오는 중…"
              : "검지로 그려요. 엄지+검지 간격으로 브러시 크기를 조절하고, 두 번 벌렸다 모으면 패턴이 바뀌어요."}
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {(handStatus === "denied" || handStatus === "error") && (
          <motion.div
            key="hand-err"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            style={{
              position: "absolute", bottom: 86, left: 32,
              maxWidth: 260, pointerEvents: "none", zIndex: 1000,
              fontFamily: "'Pretendard Variable', Pretendard, sans-serif", fontSize: "11px", lineHeight: 1.6,
              color: "rgba(247,125,166,0.9)", letterSpacing: "-0.01em",
            }}
          >
            {handStatus === "denied"
              ? "카메라 권한이 거부됐어요. 마우스로 계속 진행할 수 있어요."
              : "손 인식을 시작하지 못했어요. 마우스로 계속 진행할 수 있어요."}
          </motion.div>
        )}
      </AnimatePresence>

      {/* 완료 버튼 — 드로잉 중일 때 하단 우측에 표시 */}
      <AnimatePresence>
        {hasStarted && !isComplete && (
          <motion.button
            key="complete"
            ref={completeBtnRef}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0, scale: dwellProgress > 0 ? 1.12 : 1 }}
            exit={{ opacity: 0, y: 8 }}
            transition={{ duration: 0.5, delay: 0.4 }}
            onClick={handleComplete}
            style={{
              position: "absolute", bottom: 32, right: 32,
              height: 36,
              padding: "0 20px",
              background: "#F77DA6",
              border: dwellProgress > 0 ? "2px solid #ffffff" : "none",
              borderRadius: "18px",
              display: "flex", alignItems: "center", justifyContent: "center",
              cursor: "pointer",
              color: "#ffffff",
              fontFamily: "'Univers Condensed','Arial Narrow',sans-serif",
              fontWeight: 700,
              fontSize: "13px",
              letterSpacing: "-0.01em",
              textTransform: "uppercase",
              zIndex: 1000,
              whiteSpace: "nowrap",
              overflow: "hidden",
              boxShadow: dwellProgress > 0 ? "0 0 0 6px rgba(247,125,166,0.25)" : "none",
            }}
          >
            {/* 핸드모드 dwell-click 진행률 오버레이 — 손가락을 버튼 위에 머무르면 채워지며 자동 발동 */}
            {handMode && dwellProgress > 0 && (
              <span style={{
                position: "absolute", inset: 0,
                width: `${dwellProgress * 100}%`,
                background: "rgba(255,255,255,0.35)",
                transition: "width 0.05s linear",
                pointerEvents: "none",
              }} />
            )}
            <span style={{ position: "relative" }}>COMPLETE</span>
          </motion.button>
        )}
      </AnimatePresence>

      {/* 새로고침 + 저장 버튼 — 완성 후 표시 */}
      <AnimatePresence>
        {showSlogan && (
          <>
            {/* 저장 버튼 */}
            <motion.button
              key="save"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.8, delay: 0.8 }}
              onClick={handleSave}
              style={{
                position: "absolute", bottom: 32, right: 88,
                width: 44, height: 44,
                background: "rgba(255,255,255,0.1)",
                border: "1px solid rgba(255,255,255,0.3)",
                borderRadius: "50%",
                display: "flex", alignItems: "center", justifyContent: "center",
                cursor: "pointer",
                color: "#ffffff",
                zIndex: 1000,
              }}
              title="이미지 저장"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                <polyline points="7 10 12 15 17 10"/>
                <line x1="12" y1="15" x2="12" y2="3"/>
              </svg>
            </motion.button>

            {/* 새로고침 버튼 */}
            <motion.button
              key="refresh"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.8, delay: 0.6 }}
              onClick={() => window.location.reload()}
              style={{
                position: "absolute", bottom: 32, right: 32,
                width: 44, height: 44,
                background: "rgba(255,255,255,0.1)",
                border: "1px solid rgba(255,255,255,0.3)",
                borderRadius: "50%",
                display: "flex", alignItems: "center", justifyContent: "center",
                cursor: "pointer",
                color: "#ffffff",
                zIndex: 1000,
              }}
              title="다시 시작"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
                <path d="M3 3v5h5"/>
              </svg>
            </motion.button>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}
