/**
 * Bộ đọc Đề thi & Tự cắt Hình ảnh Cục bộ (100% không cần API Key, không giới hạn lượt dùng):
 * 1. Computer Vision thuần JS phát hiện vùng đồ thị, sơ đồ, hình vẽ trên từng trang PDF / ảnh chụp
 * 2. Che trắng vùng hình trước khi đưa vào Tesseract OCR tiếng Việt để không bị nhiễu chữ trên trục tọa độ
 * 3. Lọc tự động câu Trắc nghiệm (bỏ qua phần Tự luận, số trang) và tự ghép hình vào đúng câu hỏi
 */

import {
  parseBulkQuestions,
  compressCanvasToDataUrl,
  loadTesseractScript,
  normalizePromptKey
} from './parser.js';

const HEADER_LINE_REGEX = /^(?:(?:Câu(?:\s+hỏi)?|Bài|Question|Q)\s*\d+(?:\s*[:.)\-]|\s*$)|\d+\s*[.)]\s+\S)/i;
const ESSAY_SECTION_REGEX = /^(?:(?:Phần|Mục)\s*(?:\d+|[IVX]+)\s*[:.\-]?\s*|[IVX]+\.\s*|[A-B]\.\s*)?(?:Tự\s*luận|Bài\s*tập\s*tự\s*luận|Câu\s*hỏi\s*tự\s*luận)\s*:?\s*$/i;

/**
 * Phát hiện tọa độ các vùng hình vẽ / đồ thị / sơ đồ từ buffer RGBA thuần (không phụ thuộc DOM).
 */
export function detectFigureBoxesFromRgba(rgba, width, height) {
  if (!rgba || width < 100 || height < 100) return [];

  const CELL = 4;
  const cols = Math.ceil(width / CELL);
  const rows = Math.ceil(height / CELL);
  const totalCells = cols * rows;

  const inkGrid = new Uint8Array(totalCells);
  const seedGrid = new Uint8Array(totalCells);

  // 1. Quét pixel mực tối & pixel có màu (đường đồ thị đỏ/xanh, khối cam...)
  for (let y = 0; y < height; y++) {
    const cy = Math.floor(y / CELL);
    const rowOff = cy * cols;
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const a = rgba[idx + 3];
      if (a < 64) continue;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum < 215) {
        const cx = Math.floor(x / CELL);
        inkGrid[rowOff + cx] = 1;

        const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
        const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
        const diff = maxC - minC;
        if (maxC > 45 && diff >= 32 && diff / maxC >= 0.24) {
          seedGrid[rowOff + cx] = 1;
        }
      }
    }
  }

  // 2. Phát hiện nét dọc dài >= 42px (trục Oy, cạnh hộp, mạch điện)
  for (let x = 0; x < width; x += 2) {
    const cx = Math.floor(x / CELL);
    let run = 0;
    let runStart = 0;
    for (let y = 0; y < height; y++) {
      const idx = (y * width + x) * 4;
      const lum = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
      if (rgba[idx + 3] >= 64 && lum < 215) {
        if (run === 0) runStart = y;
        run++;
      } else {
        if (run >= 42) {
          for (let sy = runStart; sy < y; sy += CELL) {
            seedGrid[Math.floor(sy / CELL) * cols + cx] = 1;
          }
        }
        run = 0;
      }
    }
    if (run >= 42) {
      for (let sy = runStart; sy < height; sy += CELL) {
        seedGrid[Math.floor(sy / CELL) * cols + cx] = 1;
      }
    }
  }

  // 3. Phát hiện nét ngang dài >= 95px (trục Ox, mũi tên, cạnh ngang)
  for (let y = 0; y < height; y += 2) {
    const cy = Math.floor(y / CELL);
    const rowOff = cy * cols;
    let run = 0;
    let runStart = 0;
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const lum = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
      if (rgba[idx + 3] >= 64 && lum < 215) {
        if (run === 0) runStart = x;
        run++;
      } else {
        if (run >= 95) {
          for (let sx = runStart; sx < x; sx += CELL) {
            seedGrid[rowOff + Math.floor(sx / CELL)] = 1;
          }
        }
        run = 0;
      }
    }
    if (run >= 95) {
      for (let sx = runStart; sx < width; sx += CELL) {
        seedGrid[rowOff + Math.floor(sx / CELL)] = 1;
      }
    }
  }

  // 4. Giãn nở nhẹ 2 ô (~8px) để gom nhãn trục tọa độ & đường cong thành 1 khối
  const DILATE_R = 2;
  const dilated = new Uint8Array(totalCells);
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      if (!inkGrid[cy * cols + cx]) continue;
      const y0 = Math.max(0, cy - DILATE_R);
      const y1 = Math.min(rows - 1, cy + DILATE_R);
      const x0 = Math.max(0, cx - DILATE_R);
      const x1 = Math.min(cols - 1, cx + DILATE_R);
      for (let ny = y0; ny <= y1; ny++) {
        const off = ny * cols;
        for (let nx = x0; nx <= x1; nx++) {
          dilated[off + nx] = 1;
        }
      }
    }
  }

  // 5. BFS gom thành phần liên thông có chứa hạt giống đồ họa
  const visited = new Uint8Array(totalCells);
  const rawBoxes = [];
  const queue = new Int32Array(totalCells);

  for (let i = 0; i < totalCells; i++) {
    if (!dilated[i] || visited[i]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = i;
    visited[i] = 1;

    let minCx = cols;
    let maxCx = 0;
    let minCy = rows;
    let maxCy = 0;
    let seedCount = 0;

    while (head < tail) {
      const cur = queue[head++];
      const cx = cur % cols;
      const cy = Math.floor(cur / cols);
      if (cx < minCx) minCx = cx;
      if (cx > maxCx) maxCx = cx;
      if (cy < minCy) minCy = cy;
      if (cy > maxCy) maxCy = cy;
      if (seedGrid[cur]) seedCount++;

      const neighbors = [
        cx > 0 ? cur - 1 : -1,
        cx + 1 < cols ? cur + 1 : -1,
        cy > 0 ? cur - cols : -1,
        cy + 1 < rows ? cur + cols : -1
      ];
      for (const nb of neighbors) {
        if (nb >= 0 && dilated[nb] && !visited[nb]) {
          visited[nb] = 1;
          queue[tail++] = nb;
        }
      }
    }

    if (seedCount < 3) continue;
    const x = minCx * CELL;
    const y = minCy * CELL;
    const w = (maxCx - minCx + 1) * CELL;
    const h = (maxCy - minCy + 1) * CELL;

    if (w >= 75 && h >= 60 && w < width * 0.9 && h < height * 0.82) {
      rawBoxes.push({ x, y, w, h });
    }
  }

  // 6. Gộp các khung chồng lấn hoặc nằm rất sát nhau (<= 18px)
  const merged = [];
  rawBoxes.sort((a, b) => a.y - b.y || a.x - b.x);
  for (const box of rawBoxes) {
    let absorbed = false;
    for (const target of merged) {
      const gap = 18;
      const overlapX = box.x <= target.x + target.w + gap && box.x + box.w + gap >= target.x;
      const overlapY = box.y <= target.y + target.h + gap && box.y + box.h + gap >= target.y;
      if (overlapX && overlapY) {
        const nx = Math.min(target.x, box.x);
        const ny = Math.min(target.y, box.y);
        const ex = Math.max(target.x + target.w, box.x + box.w);
        const ey = Math.max(target.y + target.h, box.y + box.h);
        if (ex - nx < width * 0.9 && ey - ny < height * 0.82) {
          target.x = nx;
          target.y = ny;
          target.w = ex - nx;
          target.h = ey - ny;
          absorbed = true;
          break;
        }
      }
    }
    if (!absorbed) merged.push({ ...box });
  }

  // 7. Thêm lề đệm sạch để giữ đủ nhãn trục và chú thích "Hình 1"
  return merged.map(b => {
    const x = Math.max(0, b.x - 14);
    const y = Math.max(0, b.y - 14);
    const ex = Math.min(width, b.x + b.w + 14);
    const ey = Math.min(height, b.y + b.h + 24);
    const w = ex - x;
    const h = ey - y;
    return {
      x,
      y,
      w,
      h,
      centerY: y + h / 2,
      normalizedBox: {
        ymin: Math.round((y / height) * 1000),
        xmin: Math.round((x / width) * 1000),
        ymax: Math.round((ey / height) * 1000),
        xmax: Math.round((ex / width) * 1000)
      }
    };
  });
}

export function detectFiguresOnCanvas(canvas) {
  const ctx = canvas.getContext('2d');
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const boxes = detectFigureBoxesFromRgba(imgData.data, canvas.width, canvas.height);

  return boxes.map(box => {
    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = box.w;
    cropCanvas.height = box.h;
    const cCtx = cropCanvas.getContext('2d');
    cCtx.drawImage(canvas, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h);
    return {
      ...box,
      imageUrl: compressCanvasToDataUrl(cropCanvas, 760)
    };
  });
}

export function createMaskedCanvasForOcr(sourceCanvas, figures = []) {
  const masked = document.createElement('canvas');
  masked.width = sourceCanvas.width;
  masked.height = sourceCanvas.height;
  const ctx = masked.getContext('2d');
  ctx.drawImage(sourceCanvas, 0, 0);
  if (figures.length > 0) {
    ctx.fillStyle = '#ffffff';
    for (const fig of figures) {
      ctx.fillRect(fig.x, fig.y, fig.w, fig.h);
    }
  }
  return masked;
}

/**
 * Chuẩn hóa các lỗi vặt thường gặp khi Tesseract OCR đọc tiếng Việt từ ảnh PDF:
 * - "Céu 1" / "Cau 1" -> "Câu 1"
 * - "a]" / "a}" -> "a)"
 * - "a)Nối dung" -> "a) Nội dung"
 */
export function cleanVietnameseOcrLine(line) {
  let s = String(line || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';

  // Sửa chữ "Câu N" bị OCR nhận nhầm thành Céu / Cáu / Cau / Càu
  s = s.replace(/^(?:C[aáàảãạâấầẩẫậeéèẻẽẹêếềểễệ]u|Cau)\s*(\d+)\b/i, 'Câu $1');

  // Sửa dấu ngoặc đáp án bị nhận nhầm thành ] hoặc }
  s = s.replace(/^(\*?[a-fA-F])\s*[\]}]\s*/, '$1) ');

  // Đảm bảo có dấu cách sau "a)" hoặc "A." nếu bị OCR dính chữ
  s = s.replace(/^(\*?[a-fA-F])([.):])([^\s\d])/, '$1$2 $3');

  return s;
}

/**
 * Tự động ghép các hình đã cắt từ PDF/ảnh vào đúng câu hỏi dựa theo vị trí dọc (Y) trên từng trang.
 */
export function matchFiguresToQuestions(questions, pageLineEntries, allFigures) {
  if (!Array.isArray(questions) || questions.length === 0 || !Array.isArray(allFigures) || allFigures.length === 0) {
    return { questions, matchedCount: 0 };
  }

  // Xác định tất cả mốc ranh giới câu hỏi & mục Tự luận trên từng trang để chặn vùng Y chuẩn xác
  const boundariesByPage = new Map();
  for (const entry of pageLineEntries) {
    const t = entry.text.trim();
    if (HEADER_LINE_REGEX.test(t) || ESSAY_SECTION_REGEX.test(t)) {
      if (!boundariesByPage.has(entry.pageNum)) boundariesByPage.set(entry.pageNum, []);
      boundariesByPage.get(entry.pageNum).push({
        text: t,
        yMin: entry.yMin,
        isEssay: ESSAY_SECTION_REGEX.test(t)
      });
    }
  }

  // Tìm vị trí (pageNum, yTop, yBottom) cho từng câu hỏi trắc nghiệm
  const qRegions = questions.map(q => {
    const numRegex = q.sourceNumber
      ? new RegExp(`^(?:Câu(?:\\s+hỏi)?|Bài|Question|Q)\\s*${q.sourceNumber}(?:\\s*[:.)\\-]|\\s*$)|^${q.sourceNumber}\\s*[.)]\\s+`, 'i')
      : null;
    const promptHead = normalizePromptKey(q.prompt).slice(0, 26);

    let hit = null;
    if (numRegex) {
      hit = pageLineEntries.find(e => numRegex.test(e.text.trim()));
    }
    if (!hit && promptHead.length >= 10) {
      hit = pageLineEntries.find(e => normalizePromptKey(e.text).includes(promptHead.slice(0, 18)));
    }
    if (!hit) return null;

    const pageBounds = boundariesByPage.get(hit.pageNum) || [];
    const nextBound = pageBounds.find(b => b.yMin > hit.yMin + 8);
    return {
      question: q,
      pageNum: hit.pageNum,
      yTop: Math.max(0, hit.yMin - 24),
      yBottom: nextBound ? nextBound.yMin : Infinity
    };
  });

  let matchedCount = 0;
  const usedQIndices = new Set();

  for (const fig of allFigures) {
    // 1. Ưu tiên câu có vùng Y bao trùm tâm của hình trên cùng trang
    let bestIdx = -1;
    let bestScore = Infinity;

    qRegions.forEach((reg, idx) => {
      if (!reg || reg.pageNum !== fig.pageNum || usedQIndices.has(idx)) return;
      if (fig.centerY >= reg.yTop && fig.centerY <= reg.yBottom) {
        const dist = Math.abs(fig.centerY - reg.yTop) - (reg.question.hasFigureRef ? 500 : 0);
        if (dist < bestScore) {
          bestScore = dist;
          bestIdx = idx;
        }
      }
    });

    // 2. Dự phòng: nếu hình nằm lệch nhẹ khỏi vùng Y nhưng câu cùng trang có nhắc "Hình/Đồ thị" và chưa có ảnh
    if (bestIdx < 0) {
      qRegions.forEach((reg, idx) => {
        if (!reg || reg.pageNum !== fig.pageNum || usedQIndices.has(idx)) return;
        if (reg.question.hasFigureRef) {
          const dist = Math.abs(fig.centerY - reg.yTop);
          if (dist < bestScore && dist < 500) {
            bestScore = dist;
            bestIdx = idx;
          }
        }
      });
    }

    if (bestIdx >= 0) {
      usedQIndices.add(bestIdx);
      const q = questions[bestIdx];
      q.imageUrl = fig.imageUrl;
      q.figureBox = { page: fig.pageNum, ...fig.normalizedBox };
      matchedCount++;
    }
  }

  return { questions, matchedCount };
}

function extractLinesFromTesseractResult(pageNum, ocrData) {
  const rawLines = Array.isArray(ocrData?.lines) && ocrData.lines.length > 0
    ? ocrData.lines
    : String(ocrData?.text || '').split('\n').map((t, i) => ({ text: t, bbox: { y0: i * 30, y1: i * 30 + 24 } }));

  const out = [];
  for (const l of rawLines) {
    const cleaned = cleanVietnameseOcrLine(l.text || '');
    if (!cleaned) continue;
    out.push({
      pageNum,
      text: cleaned,
      yMin: Number(l.bbox?.y0) || 0,
      yMax: Number(l.bbox?.y1) || 0
    });
  }
  return out;
}

/**
 * Đọc toàn bộ file PDF scan/ảnh bằng công cụ cục bộ (không cần API Key, không giới hạn).
 */
export async function processPdfWithLocalEngine(file, {
  subjectId,
  chapterId,
  mcqOnly = true,
  onProgress = () => {}
}) {
  if (!window.pdfjsLib || typeof window.pdfjsLib.getDocument !== 'function') {
    throw new Error('Thư viện đọc PDF chưa tải xong.');
  }

  onProgress('Đang tải bộ nhận diện chữ tiếng Việt (chỉ chậm ở lần đầu)...');
  const Tesseract = await loadTesseractScript();
  window.pdfjsLib.GlobalWorkerOptions.workerSrc =
    'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';

  const buf = await file.arrayBuffer();
  const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
  const worker = await Tesseract.createWorker('vie+eng');

  const allLines = [];
  const allFigures = [];

  try {
    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      onProgress(`Đang quét chữ & tìm hình trang ${pageNum}/${pdf.numPages}...`);
      const page = await pdf.getPage(pageNum);
      const viewport = page.getViewport({ scale: 2.0 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;

      const pageFigs = detectFiguresOnCanvas(canvas);
      pageFigs.forEach(f => allFigures.push({ ...f, pageNum }));

      const ocrCanvas = createMaskedCanvasForOcr(canvas, pageFigs);
      const res = await worker.recognize(ocrCanvas);
      const pageLines = extractLinesFromTesseractResult(pageNum, res?.data);
      allLines.push(...pageLines);
    }
  } finally {
    await worker.terminate().catch(() => {});
  }

  const extractedText = allLines.map(l => l.text).join('\n');
  const parsed = parseBulkQuestions(extractedText, subjectId, chapterId, { mcqOnly });
  const { questions, matchedCount } = matchFiguresToQuestions(parsed.questions, allLines, allFigures);

  return {
    questions,
    warnings: parsed.warnings,
    skippedEssayCount: parsed.skippedEssayCount || 0,
    croppedCount: matchedCount,
    detectedFiguresCount: allFigures.length,
    extractedText,
    sourceType: 'pdf-local-ocr'
  };
}

/**
 * Đọc trực tiếp file ảnh chụp màn hình / ảnh đề thi (.png, .jpg, .webp) không cần API Key.
 */
export async function processImageFileWithLocalEngine(file, {
  subjectId,
  chapterId,
  mcqOnly = true,
  onProgress = () => {}
}) {
  onProgress('Đang tải bộ nhận diện chữ tiếng Việt...');
  const Tesseract = await loadTesseractScript();

  const imgUrl = URL.createObjectURL(file);
  let canvas;
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Không thể đọc file ảnh này.'));
      el.src = imgUrl;
    });
    const scale = img.width < 1100 ? Math.min(2, 1400 / Math.max(1, img.width)) : 1;
    canvas = document.createElement('canvas');
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  } finally {
    URL.revokeObjectURL(imgUrl);
  }

  onProgress('Đang quét ảnh & tự tách hình vẽ...');
  const figs = detectFiguresOnCanvas(canvas).map(f => ({ ...f, pageNum: 1 }));
  const ocrCanvas = createMaskedCanvasForOcr(canvas, figs);

  const worker = await Tesseract.createWorker('vie+eng');
  let ocrData = null;
  try {
    const res = await worker.recognize(ocrCanvas);
    ocrData = res?.data;
  } finally {
    await worker.terminate().catch(() => {});
  }

  const lines = extractLinesFromTesseractResult(1, ocrData);
  const extractedText = lines.map(l => l.text).join('\n');
  const parsed = parseBulkQuestions(extractedText, subjectId, chapterId, { mcqOnly });
  const { questions, matchedCount } = matchFiguresToQuestions(parsed.questions, lines, figs);

  return {
    questions,
    warnings: parsed.warnings,
    skippedEssayCount: parsed.skippedEssayCount || 0,
    croppedCount: matchedCount,
    detectedFiguresCount: figs.length,
    extractedText,
    sourceType: 'image-local-ocr'
  };
}
