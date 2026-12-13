/**
 * Bộ phân tích & nhập câu hỏi trắc nghiệm đa định dạng cho UniQuiz:
 * - Văn bản / Dán hàng loạt (hỗ trợ đáp án trên 1 dòng, bảng đáp án cuối file, *đánh dấu)
 * - Tự động lọc chỉ lấy câu Trắc nghiệm & bỏ qua phần Tự luận / số trang / chú thích hình
 * - Word (.docx) tự nhận diện đáp án in đậm / gạch chân
 * - Excel / CSV (.xlsx, .xls, .csv)
 * - PDF (.pdf) gom dòng thông minh (giữ chỉ số trên/dưới & tách các cột đáp án a/b/c/d)
 * - Sinh câu hỏi từ giáo trình bằng Google Gemini AI
 */

const LETTER_TO_INDEX = { A: 0, B: 1, C: 2, D: 3, E: 4, F: 5 };
const QUESTION_HEADER_REGEX = /^(?:(?:Câu(?:\s+hỏi)?|Bài|Question|Q)\s*\d+(?:\s*[:.)\-]|\s*$)|\d+\s*[.)]\s+\S)/i;

function normalizeDifficulty(val) {
  const s = String(val || '').trim().toLowerCase();
  if (s.includes('dễ') || s === 'easy') return 'easy';
  if (s.includes('khó') || s === 'hard') return 'hard';
  return 'medium';
}

export function normalizePromptKey(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function markDuplicateQuestions(parsedQuestions, existingQuestions = []) {
  const seen = new Set(
    existingQuestions.map(q => normalizePromptKey(q.prompt)).filter(Boolean)
  );
  return parsedQuestions.map(q => {
    const key = normalizePromptKey(q.prompt);
    const isDuplicate = Boolean(key && seen.has(key));
    if (key) seen.add(key);
    return { ...q, isDuplicate };
  });
}

/**
 * Phân tích chuỗi bảng đáp án nhanh do người dùng dán vào hoặc ở cuối file:
 * - Có số câu: "1C 2A 10B", "1. C  2. A", "Câu 1: C, Câu 2: A, B"
 * - Không số câu (theo thứ tự): "C A B D" hoặc "CABD"
 */
export function parseAnswerKeyString(rawKeyText) {
  const text = String(rawKeyText || '').trim();
  const map = new Map();
  const sequentialList = [];
  if (!text) return { map, isSequential: false, sequentialList };

  const numberedRegex = /(?:Câu\s*)?(\d{1,4})\s*(?:[:.\-\/]\s*|\s+)([A-Fa-f](?:\s*[,;&+]\s*[A-Fa-f])*)|(\d{1,4})([A-Fa-f])(?=\s|$|[,;|])/gi;
  let m;
  while ((m = numberedRegex.exec(text)) !== null) {
    const num = Number(m[1] || m[3]);
    const lettersRaw = (m[2] || m[4] || '').toUpperCase();
    const indices = [...new Set((lettersRaw.match(/[A-F]/g) || []).map(l => LETTER_TO_INDEX[l]).filter(v => v !== undefined))];
    if (num > 0 && indices.length > 0) {
      map.set(num, indices);
    }
  }

  if (map.size > 0) {
    return { map, isSequential: false, sequentialList };
  }

  // Nếu không có số thứ tự, thử tách theo dãy chữ cái A-F ("C A B D" hoặc "CABD")
  const tokens = text.toUpperCase().split(/[\s,;|\n]+/).filter(Boolean);
  if (tokens.length === 1 && /^[A-F]+$/.test(tokens[0])) {
    tokens[0].split('').forEach(ch => {
      sequentialList.push([LETTER_TO_INDEX[ch]]);
    });
  } else if (tokens.length > 0 && tokens.every(t => /^[A-F](?:[,+&][A-F])*$/.test(t))) {
    tokens.forEach(t => {
      const letters = t.match(/[A-F]/g) || [];
      const indices = [...new Set(letters.map(l => LETTER_TO_INDEX[l]).filter(v => v !== undefined))];
      if (indices.length > 0) sequentialList.push(indices);
    });
  }

  return { map, isSequential: sequentialList.length > 0, sequentialList };
}

/**
 * Tách bảng đáp án ở cuối file dạng:
 * ĐÁP ÁN:
 * 1A 2B 3C 4D   hoặc   1. A  2. B   hoặc   Câu 1: A, Câu 2: B, C
 */
function extractTrailingAnswerKey(rawText) {
  const text = String(rawText || '').replace(/\r\n/g, '\n');
  const lines = text.split('\n');

  let keyHeaderIdx = -1;
  const searchStart = Math.max(1, Math.floor(lines.length * 0.3));
  for (let i = lines.length - 1; i >= searchStart; i--) {
    const t = lines[i].trim();
    if (/^(?:#+\s*)?(?:BẢNG\s+ĐÁP\s+ÁN|ĐÁP\s+ÁN(?:\s+THAM\s+KHẢO|\s+CHI\s+TIẾT|\s+TRẮC\s+NGHIỆM)?|ANSWER\s*KEY|KEY)\s*:?\s*$/i.test(t)) {
      keyHeaderIdx = i;
      break;
    }
  }

  const keyMap = new Map();
  if (keyHeaderIdx < 0) {
    return { bodyText: text, keyMap };
  }

  const tailText = lines.slice(keyHeaderIdx + 1).join(' ');
  const parsedKey = parseAnswerKeyString(tailText);
  if (parsedKey.map.size === 0) {
    return { bodyText: text, keyMap };
  }

  return {
    bodyText: lines.slice(0, keyHeaderIdx).join('\n').trim(),
    keyMap: parsedKey.map
  };
}

function isNoiseLine(trimmed) {
  if (!trimmed) return false;
  if (/^(?:Trang|Page)\s+\d+(?:\s*\/\s*\d+)?\s*$/i.test(trimmed)) return true;
  if (/^[-–—]\s*\d+\s*[-–—]$/.test(trimmed)) return true;
  if (/^(?:Hình|Đồ thị|Sơ đồ|Bảng)\s*\d+\s*\.?\s*$/i.test(trimmed)) return true;
  if (/^[-–—]{2,}\s*Hết\s*[-–—]{2,}$/i.test(trimmed) || /^HẾT\.?$/i.test(trimmed)) return true;
  if (/^(?:hotropka\.io\.vn|ACourse\s*[-–])/i.test(trimmed)) return true;
  return false;
}

function isMcqSectionHeader(trimmed) {
  if (!trimmed || trimmed.length > 75) return false;
  return /^(?:(?:Phần|Mục)\s*(?:\d+|[IVX]+)\s*[:.\-]?\s*|[IVX]+\.\s*|[A-B]\.\s*)?Trắc\s*nghiệm(?:\s*khách\s*quan)?\s*:?\s*$/i.test(trimmed);
}

function isEssaySectionHeader(trimmed) {
  if (!trimmed || trimmed.length > 75) return false;
  return /^(?:(?:Phần|Mục)\s*(?:\d+|[IVX]+)\s*[:.\-]?\s*|[IVX]+\.\s*|[A-B]\.\s*)?(?:Tự\s*luận|Bài\s*tập\s*tự\s*luận|Câu\s*hỏi\s*tự\s*luận)\s*:?\s*$/i.test(trimmed);
}

/**
 * Làm sạch số trang, tiêu đề nhiễu và tự động bỏ phần Tự luận (khi mcqOnly = true)
 */
function preprocessExamText(rawText, { mcqOnly = true } = {}) {
  const lines = String(rawText || '').replace(/\r\n/g, '\n').split('\n');

  // Nếu có tiêu đề "Phần 1: Trắc nghiệm" xuất hiện trước câu hỏi đầu tiên thì cắt bỏ phần tiêu đề trường/đề ở trên
  let startIdx = 0;
  if (mcqOnly) {
    const firstQIdx = lines.findIndex(l => QUESTION_HEADER_REGEX.test(l.trim()));
    const firstMcqIdx = lines.findIndex(l => isMcqSectionHeader(l.trim()));
    if (firstMcqIdx >= 0 && (firstQIdx < 0 || firstMcqIdx <= firstQIdx)) {
      startIdx = firstMcqIdx + 1;
    }
  }

  const keptLines = [];
  let inEssaySection = false;
  let skippedEssayInSection = 0;

  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (isNoiseLine(trimmed)) continue;

    if (mcqOnly) {
      if (isEssaySectionHeader(trimmed)) {
        inEssaySection = true;
        continue;
      }
      if (isMcqSectionHeader(trimmed)) {
        inEssaySection = false;
        continue;
      }
      if (inEssaySection) {
        if (QUESTION_HEADER_REGEX.test(trimmed)) {
          skippedEssayInSection++;
        }
        continue;
      }
    }

    keptLines.push(line);
  }

  return {
    cleanedText: keptLines.join('\n').trim(),
    skippedEssayInSection
  };
}

/**
 * Phát hiện câu tự luận có các ý nhỏ a., b. (ví dụ "a. Tính...", "b. Xác định...")
 * mà không phải câu trắc nghiệm Đúng/Sai
 */
function isLikelyEssayQuestion(prompt, options) {
  if (options.length < 2) return true;
  if (options.length >= 3) return false;

  // Khi có đúng 2 lựa chọn a, b: giữ lại nếu là câu Đúng/Sai hoặc Có/Không
  const joined = options.map(o => o.trim().toLowerCase()).join(' | ');
  if (/^(?:đúng|sai|true|false|có|không)\b/.test(options[0].trim().toLowerCase()) &&
      /^(?:đúng|sai|true|false|có|không)\b/.test(options[1].trim().toLowerCase())) {
    return false;
  }

  const essayVerbRegex = /^(?:tính|xác định|chứng minh|giải thích|mô tả|trình bày|phân tích|viết|tìm|so sánh|nêu|lập|vẽ|cho biết|hãy|nhận xét|đánh giá|công mà|nhiệt lượng|vận tốc|gia tốc|lực)\b/i;
  const essaySignalCount = options.filter(opt => {
    const t = opt.trim();
    return essayVerbRegex.test(t) || t.endsWith('?');
  }).length;

  if (essaySignalCount >= 1) return true;
  if (/trong mỗi quá trình,?\s*hãy xác định/i.test(prompt)) return true;
  return false;
}

/**
 * Tách các lựa chọn viết trên cùng 1 dòng, ví dụ:
 * "A. Java   B. Python   C. C++   D. Go" hoặc "a) 10 N/m.   b) 100 N/m." -> thành các dòng riêng
 */
function expandInlineOptionsLine(line) {
  const trimmed = line.trim();
  const markerRegex = /(^|\s)(\*?[A-Fa-f]\s*[.):]\s+)/g;
  const matches = [];
  let m;
  while ((m = markerRegex.exec(trimmed)) !== null) {
    const markerStart = m.index + m[1].length;
    const rawMarker = m[2];
    const letter = rawMarker.replace('*', '').trim()[0].toUpperCase();
    matches.push({
      pos: markerStart,
      letterIdx: LETTER_TO_INDEX[letter]
    });
  }

  if (matches.length < 2) return [line];

  const validSplits = [];
  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    if (validSplits.length === 0) {
      if (cur.letterIdx === 0 || cur.pos === 0) {
        validSplits.push(cur);
      }
    } else {
      const prev = validSplits[validSplits.length - 1];
      if (cur.letterIdx === prev.letterIdx + 1) {
        validSplits.push(cur);
      }
    }
  }

  if (validSplits.length < 2) return [line];

  const out = [];
  if (validSplits[0].pos > 0) {
    const prefix = trimmed.slice(0, validSplits[0].pos).trim();
    if (prefix) out.push(prefix);
  }
  for (let i = 0; i < validSplits.length; i++) {
    const start = validSplits[i].pos;
    const end = i + 1 < validSplits.length ? validSplits[i + 1].pos : trimmed.length;
    const seg = trimmed.slice(start, end).trim();
    if (seg) out.push(seg);
  }
  return out;
}

function splitIntoQuestionBlocks(rawText) {
  const text = String(rawText || '').replace(/\r\n/g, '\n').trim();
  if (!text) return [];

  const lines = text.split('\n');
  const blocks = [];
  let current = [];
  let inCodeFence = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('```')) {
      inCodeFence = !inCodeFence;
    }

    const isNewHeader = !inCodeFence && QUESTION_HEADER_REGEX.test(trimmed);
    if (isNewHeader && current.length > 0) {
      const currentText = current.join('\n').trim();
      if (currentText) blocks.push(currentText);
      current = [line];
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) {
    const lastText = current.join('\n').trim();
    if (lastText) blocks.push(lastText);
  }

  if (blocks.length === 1 && !QUESTION_HEADER_REGEX.test(blocks[0].split('\n')[0].trim())) {
    const splitByBlank = text.split(/\n\s*\n(?=(?:[^\n]*\n){1,})/).map(s => s.trim()).filter(Boolean);
    if (splitByBlank.length > 1) return splitByBlank;
  }

  return blocks;
}

export function parseBulkQuestions(rawText, subjectId, chapterId, { mcqOnly = true } = {}) {
  const { bodyText, keyMap } = extractTrailingAnswerKey(rawText);
  const { cleanedText, skippedEssayInSection } = preprocessExamText(bodyText, { mcqOnly });
  const blocks = splitIntoQuestionBlocks(cleanedText);
  const questions = [];
  const warnings = [];
  let skippedEssayCount = skippedEssayInSection;

  blocks.forEach((block, blockIdx) => {
    const rawLines = block.split('\n');
    const lines = [];
    let codeFenceCheck = false;
    for (const rl of rawLines) {
      if (rl.trim().startsWith('```')) {
        codeFenceCheck = !codeFenceCheck;
        lines.push(rl);
      } else if (!codeFenceCheck) {
        lines.push(...expandInlineOptionsLine(rl));
      } else {
        lines.push(rl);
      }
    }

    const promptLines = [];
    const options = [];
    const starredIndices = [];
    let explicitCorrectIndices = null;
    const explanationLines = [];
    let difficulty = 'medium';

    let section = 'prompt'; // 'prompt' | 'option' | 'explanation' | 'meta'
    let inCodeFence = false;

    for (const rawLine of lines) {
      const line = rawLine.trimEnd();
      const trimmed = line.trim();
      if (trimmed.startsWith('```')) {
        inCodeFence = !inCodeFence;
      }

      if (!inCodeFence) {
        const ansMatch = trimmed.match(/^(?:Đáp\s*án(?:\s*đúng)?|Answer|Ans|Key|ĐA)\s*[:\-]\s*(.+)$/i);
        if (ansMatch) {
          const letters = ansMatch[1].toUpperCase().match(/\b[A-F]\b/g) || ansMatch[1].toUpperCase().match(/[A-F]/g);
          if (letters && letters.length > 0) {
            explicitCorrectIndices = [...new Set(letters.map(l => LETTER_TO_INDEX[l]).filter(idx => idx !== undefined))];
          }
          section = 'meta';
          continue;
        }

        const expMatch = trimmed.match(/^(?:Giải\s*thích|Ghi\s*chú|Explanation|Explain|Note)\s*[:\-]\s*(.*)$/i);
        if (expMatch) {
          section = 'explanation';
          if (expMatch[1].trim()) explanationLines.push(expMatch[1].trim());
          continue;
        }

        const diffMatch = trimmed.match(/^(?:Mức\s*độ|Độ\s*khó|Difficulty)\s*[:\-]\s*(.+)$/i);
        if (diffMatch) {
          difficulty = normalizeDifficulty(diffMatch[1]);
          section = 'meta';
          continue;
        }

        const optMatch = trimmed.match(/^(\*)?\s*([A-Fa-f])\s*[.):]\s+(.+)$/);
        if (optMatch) {
          const isStarred = Boolean(optMatch[1]);
          const letter = optMatch[2].toUpperCase();
          const expectedIdx = LETTER_TO_INDEX[letter];
          if (options.length > 0 || expectedIdx === 0) {
            const idx = options.length;
            options.push(optMatch[3].trim());
            if (isStarred) starredIndices.push(idx);
            section = 'option';
            continue;
          }
        }
      }

      if (section === 'prompt') {
        promptLines.push(line);
      } else if (section === 'option' && options.length > 0) {
        options[options.length - 1] += '\n' + trimmed;
      } else if (section === 'explanation') {
        explanationLines.push(line);
      }
    }

    let prompt = promptLines.join('\n').trim();
    let detectedQNum = null;
    const qNumMatch =
      prompt.match(/^(?:Câu(?:\s+hỏi)?|Bài|Question|Q)\s*(\d+)(?:\s*[:.)\-]|\s*\n|\s*$)/i) ||
      prompt.match(/^(\d+)\s*[.)]\s+/);
    if (qNumMatch) {
      detectedQNum = Number(qNumMatch[1]);
    }

    prompt = prompt.replace(/^(?:Câu(?:\s+hỏi)?|Bài|Question|Q)\s*\d+(?:\s*[:.)\-]\s*|\s*\n+|\s*$)/i, '');
    prompt = prompt.replace(/^\d+\s*[.)]\s+/, '').trim();

    if (!prompt) return;

    if (mcqOnly && isLikelyEssayQuestion(prompt, options)) {
      skippedEssayCount++;
      return;
    }

    if (options.length < 2) {
      warnings.push(`Khối #${blockIdx + 1} có ít hơn 2 đáp án (${prompt.slice(0, 45)}...).`);
      return;
    }

    let correctIndices = null;
    if (explicitCorrectIndices && explicitCorrectIndices.length > 0) {
      correctIndices = explicitCorrectIndices.filter(i => i >= 0 && i < options.length);
    } else if (starredIndices.length > 0) {
      correctIndices = starredIndices.filter(i => i >= 0 && i < options.length);
    } else if (keyMap.size > 0) {
      const keyHit = (detectedQNum && keyMap.get(detectedQNum)) || keyMap.get(blockIdx + 1);
      if (keyHit) {
        correctIndices = keyHit.filter(i => i >= 0 && i < options.length);
      }
    }

    let needsAnswer = false;
    if (!correctIndices || correctIndices.length === 0) {
      correctIndices = [0];
      needsAnswer = true;
    }

    const hasFigureRef = /\b(?:Hình|Đồ thị|Sơ đồ|Bản vẽ|Figure|Fig\.)\s*\d*\b/i.test(prompt);

    questions.push({
      subjectId,
      chapterId: chapterId || 'general',
      type: correctIndices.length > 1 ? 'multiple' : 'single',
      prompt,
      imageUrl: '',
      options,
      correctIndices,
      explanation: explanationLines.join('\n').trim(),
      difficulty,
      needsAnswer,
      sourceNumber: detectedQNum || blockIdx + 1,
      hasFigureRef
    });
  });

  return { questions, warnings, skippedEssayCount };
}

/* ==================== FILE IMPORTERS (.docx, .xlsx, .csv, .pdf, .txt) ==================== */

function isElementMarkedCorrect(el) {
  if (!el) return false;
  const fullText = (el.textContent || '').replace(/\s+/g, ' ').trim();
  if (!fullText) return false;

  const markedNodes = el.querySelectorAll('strong, b, u, mark');
  if (markedNodes.length === 0) return false;

  let markedLen = 0;
  markedNodes.forEach(node => {
    markedLen += (node.textContent || '').replace(/\s+/g, ' ').trim().length;
  });

  return markedLen / fullText.length >= 0.55;
}

export async function parseDocxArrayBuffer(arrayBuffer, subjectId, chapterId, options = { mcqOnly: true }) {
  if (!window.mammoth || typeof window.mammoth.convertToHtml !== 'function') {
    throw new Error('Thư viện đọc file Word (.docx) chưa tải xong. Hãy kiểm tra kết nối mạng.');
  }

  const result = await window.mammoth.convertToHtml({ arrayBuffer });
  const doc = new DOMParser().parseFromString(result.value, 'text/html');
  const blocks = [...doc.body.querySelectorAll('p, li, h1, h2, h3, h4, td')];

  const linesMeta = [];
  for (const el of blocks) {
    if (el.tagName === 'P' && el.closest('li')) continue;
    const rawHtml = el.innerHTML || '';
    if (/<br\s*\/?>/i.test(rawHtml)) {
      const parts = rawHtml.split(/<br\s*\/?>/i);
      for (const partHtml of parts) {
        const tmp = document.createElement('div');
        tmp.innerHTML = partHtml;
        const txt = (tmp.textContent || '').replace(/\u00a0/g, ' ').trim();
        if (txt) {
          linesMeta.push({ text: txt, marked: isElementMarkedCorrect(tmp) });
        }
      }
    } else {
      const txt = (el.textContent || '').replace(/\u00a0/g, ' ').trim();
      if (txt) {
        linesMeta.push({ text: txt, marked: isElementMarkedCorrect(el) });
      }
    }
  }

  const optRegex = /^([A-Fa-f])\s*[.):]\s+(.+)$/;

  const grouped = [];
  let curGroup = [];
  for (const item of linesMeta) {
    const expanded = expandInlineOptionsLine(item.text);
    if (expanded.length > 1) {
      expanded.forEach(subLine => {
        if (QUESTION_HEADER_REGEX.test(subLine) && curGroup.length > 0) {
          grouped.push(curGroup);
          curGroup = [];
        }
        curGroup.push({ text: subLine, marked: false });
      });
    } else {
      if (QUESTION_HEADER_REGEX.test(item.text) && curGroup.length > 0) {
        grouped.push(curGroup);
        curGroup = [];
      }
      curGroup.push(item);
    }
  }
  if (curGroup.length > 0) grouped.push(curGroup);

  const reconstructedLines = [];
  for (const group of grouped) {
    const optionEntries = group.filter(entry => optRegex.test(entry.text));
    const markedOptionsCount = optionEntries.filter(entry => entry.marked).length;
    const useBoldHint = markedOptionsCount > 0 && markedOptionsCount < optionEntries.length;

    for (const entry of group) {
      if (useBoldHint && entry.marked && optRegex.test(entry.text) && !entry.text.startsWith('*')) {
        reconstructedLines.push('*' + entry.text);
      } else {
        reconstructedLines.push(entry.text);
      }
    }
  }

  const extractedText = reconstructedLines.join('\n');
  const parsed = parseBulkQuestions(extractedText, subjectId, chapterId, options);
  return {
    ...parsed,
    extractedText,
    sourceType: 'docx'
  };
}

function normalizeColName(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function parseSpreadsheetArrayBuffer(arrayBuffer, subjectId, chapterId) {
  if (!window.XLSX || typeof window.XLSX.read !== 'function') {
    throw new Error('Thư viện đọc file Excel/CSV chưa tải xong. Hãy kiểm tra kết nối mạng.');
  }

  const wb = window.XLSX.read(arrayBuffer, { type: 'array' });
  const firstSheetName = wb.SheetNames[0];
  if (!firstSheetName) {
    return { questions: [], warnings: ['File Excel/CSV không có sheet dữ liệu nào.'], skippedEssayCount: 0, extractedText: '', sourceType: 'spreadsheet' };
  }

  const sheet = wb.Sheets[firstSheetName];
  const rows = window.XLSX.utils.sheet_to_json(sheet, { defval: '' });
  const questions = [];
  const warnings = [];

  rows.forEach((row, rowIdx) => {
    const normMap = new Map();
    Object.entries(row).forEach(([k, v]) => {
      normMap.set(normalizeColName(k), String(v ?? '').trim());
    });

    const pick = candidates => {
      for (const c of candidates) {
        const val = normMap.get(c);
        if (val) return val;
      }
      return '';
    };

    const prompt = pick(['cau hoi', 'noi dung', 'noi dung cau hoi', 'question', 'prompt', 'de bai']);
    const optA = pick(['a', 'dap an a', 'lua chon a', 'option a', 'opt a']);
    const optB = pick(['b', 'dap an b', 'lua chon b', 'option b', 'opt b']);
    const optC = pick(['c', 'dap an c', 'lua chon c', 'option c', 'opt c']);
    const optD = pick(['d', 'dap an d', 'lua chon d', 'option d', 'opt d']);
    const optE = pick(['e', 'dap an e', 'lua chon e', 'option e', 'opt e']);
    const optF = pick(['f', 'dap an f', 'lua chon f', 'option f', 'opt f']);

    const options = [optA, optB, optC, optD, optE, optF].filter(Boolean);
    if (!prompt || options.length < 2) {
      if (prompt || options.length > 0) {
        warnings.push(`Dòng ${rowIdx + 2} trong bảng thiếu câu hỏi hoặc có ít hơn 2 đáp án.`);
      }
      return;
    }

    const rawAnswer = pick(['dap an', 'dap an dung', 'ket qua', 'answer', 'key', 'correct', 'dung']);
    const explanation = pick(['giai thich', 'explanation', 'note', 'ghi chu']);
    const difficulty = normalizeDifficulty(pick(['do kho', 'muc do', 'difficulty']));

    let correctIndices = [];
    if (rawAnswer) {
      const upper = rawAnswer.toUpperCase().trim();
      const letterTokens = upper.match(/^[A-F](?:\s*[,;&+\s]\s*[A-F])*$/);
      if (letterTokens) {
        const letters = upper.match(/[A-F]/g) || [];
        correctIndices = [...new Set(letters.map(l => LETTER_TO_INDEX[l]).filter(i => i !== undefined && i < options.length))];
      } else {
        const lowerAns = rawAnswer.toLowerCase();
        const foundIdx = options.findIndex(o => o.toLowerCase() === lowerAns);
        if (foundIdx >= 0) correctIndices = [foundIdx];
      }
    }

    let needsAnswer = false;
    if (correctIndices.length === 0) {
      correctIndices = [0];
      needsAnswer = true;
    }

    questions.push({
      subjectId,
      chapterId: chapterId || 'general',
      type: correctIndices.length > 1 ? 'multiple' : 'single',
      prompt,
      imageUrl: '',
      options,
      correctIndices,
      explanation,
      difficulty,
      needsAnswer,
      sourceNumber: rowIdx + 1,
      hasFigureRef: /\b(?:Hình|Đồ thị|Sơ đồ|Bản vẽ|Figure|Fig\.)\s*\d*\b/i.test(prompt)
    });
  });

  return {
    questions,
    warnings,
    skippedEssayCount: 0,
    extractedText: '',
    sourceType: 'spreadsheet'
  };
}

/**
 * Gom item của PDF.js thành từng dòng theo tọa độ Y (chấp nhận lệch chỉ số trên/dưới)
 * và sắp theo tọa độ X để giữ đúng thứ tự cột ngang (a) ... b) ... c) ... d) ...).
 */
function reconstructPdfPageLines(items) {
  const validItems = (items || [])
    .filter(it => it && typeof it.str === 'string' && it.str.length > 0)
    .map(it => {
      const tr = it.transform || [10, 0, 0, 10, 0, 0];
      const fontSize = Math.abs(tr[0] || tr[3] || 10);
      return {
        str: it.str,
        x: Number(tr[4]) || 0,
        y: Number(tr[5]) || 0,
        width: Number(it.width) || it.str.length * fontSize * 0.45,
        fontSize
      };
    });

  if (validItems.length === 0) return [];

  // Sắp xếp từ trên xuống dưới (Y giảm dần), rồi trái sang phải (X tăng dần)
  validItems.sort((a, b) => b.y - a.y || a.x - b.x);

  const lines = [];
  for (const item of validItems) {
    if (!item.str.trim() && item.str !== ' ') continue;
    let targetLine = null;
    for (let i = lines.length - 1; i >= 0 && i >= lines.length - 4; i--) {
      const line = lines[i];
      const tol = Math.max(5.5, line.baseFont * 0.55);
      if (Math.abs(item.y - line.y) <= tol) {
        targetLine = line;
        break;
      }
    }

    if (targetLine) {
      targetLine.items.push(item);
    } else {
      lines.push({ y: item.y, baseFont: item.fontSize, items: [item] });
    }
  }

  return lines
    .map(line => {
      line.items.sort((a, b) => a.x - b.x);
      let out = '';
      let prevEndX = null;
      let prevStr = '';

      for (const it of line.items) {
        const s = it.str;
        if (prevEndX !== null) {
          const gap = it.x - prevEndX;
          const alreadySpaced = /\s$/.test(prevStr) || /^\s/.test(s);
          if (gap > 12) {
            out += '   ';
          } else if (gap > 1.2 && !alreadySpaced) {
            out += ' ';
          }
        }
        out += s;
        prevEndX = it.x + it.width;
        prevStr = s;
      }
      return out.replace(/[ \t]{4,}/g, '   ').trim();
    })
    .filter(Boolean);
}

export async function parsePdfArrayBuffer(arrayBuffer, subjectId, chapterId, options = { mcqOnly: true }) {
  if (!window.pdfjsLib || typeof window.pdfjsLib.getDocument !== 'function') {
    throw new Error('Thư viện đọc PDF chưa tải xong. Hãy kiểm tra kết nối mạng.');
  }

  window.pdfjsLib.GlobalWorkerOptions.workerSrc =
    'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';

  const pdf = await window.pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  const pageTexts = [];

  for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
    const page = await pdf.getPage(pageNum);
    const content = await page.getTextContent();
    const lines = reconstructPdfPageLines(content.items);
    pageTexts.push(lines.join('\n'));
  }

  const extractedText = pageTexts.join('\n');
  const meaningfulText = preprocessExamText(extractedText, { mcqOnly: false }).cleanedText.trim();
  const isScannedPdf = meaningfulText.length < 20;
  const parsed = parseBulkQuestions(extractedText, subjectId, chapterId, options);
  return {
    ...parsed,
    extractedText,
    sourceType: 'pdf',
    isScannedPdf,
    pageCount: pdf.numPages
  };
}

function arrayBufferToBase64(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const chunkSize = 0x8000;
  const chunks = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
  }
  return btoa(chunks.join(''));
}

let tesseractLoadPromise = null;
export function loadTesseractScript() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  if (!tesseractLoadPromise) {
    tesseractLoadPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
      script.async = true;
      script.onload = () => (window.Tesseract ? resolve(window.Tesseract) : reject(new Error('Không tải được Tesseract OCR.')));
      script.onerror = () => reject(new Error('Không tải được thư viện OCR từ CDN.'));
      document.head.appendChild(script);
    });
  }
  return tesseractLoadPromise;
}

/**
 * Quét chữ trực tiếp trên trình duyệt cho file PDF dạng ảnh/scan (miễn phí, không cần API Key).
 */
export async function extractTextFromPdfWithOCR(file, onProgress = () => {}) {
  if (!window.pdfjsLib || typeof window.pdfjsLib.getDocument !== 'function') {
    throw new Error('Thư viện đọc PDF chưa tải xong.');
  }
  const Tesseract = await loadTesseractScript();
  window.pdfjsLib.GlobalWorkerOptions.workerSrc =
    'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';

  const buf = await file.arrayBuffer();
  const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
  const worker = await Tesseract.createWorker('vie+eng');
  const pageTexts = [];

  try {
    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      onProgress(pageNum, pdf.numPages);
      const page = await pdf.getPage(pageNum);
      const viewport = page.getViewport({ scale: 2.0 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext('2d');
      await page.render({ canvasContext: ctx, viewport }).promise;
      const res = await worker.recognize(canvas);
      const txt = (res?.data?.text || '').trim();
      if (txt) pageTexts.push(txt);
    }
  } finally {
    await worker.terminate().catch(() => {});
  }

  return pageTexts.join('\n\n');
}

const GEMINI_MODELS = ['gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];

function sleepMs(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isTemporaryOverload(status, msg) {
  const s = String(msg || '').toLowerCase();
  return status === 503 || status === 429 || s.includes('high demand') || s.includes('overloaded') || s.includes('temporarily');
}

function extractTextFromInteractionResponse(json) {
  const steps = Array.isArray(json?.steps) ? json.steps : [];
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (step?.type === 'model_output' && Array.isArray(step.content)) {
      const texts = step.content
        .filter(p => p && p.type === 'text' && typeof p.text === 'string')
        .map(p => p.text);
      if (texts.length > 0) return texts.join('');
    }
  }
  const outputs = Array.isArray(json?.outputs) ? json.outputs : [];
  for (let i = outputs.length - 1; i >= 0; i--) {
    if (outputs[i]?.type === 'text' && typeof outputs[i].text === 'string') {
      return outputs[i].text;
    }
  }
  return '';
}

async function callGeminiInteractionsJson({
  input,
  systemInstruction = '',
  responseSchema,
  apiKey,
  onStatus = () => {}
}) {
  const errors = [];

  for (const model of GEMINI_MODELS) {
    const body = {
      model,
      store: false,
      input,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: responseSchema
      }
    };
    if (systemInstruction) {
      body.system_instruction = systemInstruction;
    }

    for (let attempt = 1; attempt <= 2; attempt++) {
      onStatus(attempt === 1 ? `Đang gọi ${model}...` : `Máy chủ Google đang cao tải, tự thử lại ${model}...`);
      const resp = await fetch('https://generativelanguage.googleapis.com/v1/interactions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify(body)
      });

      if (!resp.ok) {
        const errJson = await resp.json().catch(() => ({}));
        const msg = errJson?.error?.message || errJson?.message || `HTTP ${resp.status}`;
        if (attempt === 1 && isTemporaryOverload(resp.status, msg)) {
          onStatus(`Google đang quá tải (${model}), đợi 2.5s rồi thử lại...`);
          await sleepMs(2500);
          continue;
        }
        errors.push({ model, status: resp.status, msg });
        break;
      }

      const json = await resp.json();
      const rawText = extractTextFromInteractionResponse(json);
      if (!rawText || !rawText.trim()) {
        errors.push({ model, status: 200, msg: `Model ${model} không trả về nội dung.` });
        break;
      }

      let cleaned = rawText.trim();
      cleaned = cleaned.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```$/i, '').trim();
      return JSON.parse(cleaned);
    }
  }

  const allTransient = errors.length > 0 && errors.every(e => isTemporaryOverload(e.status, e.msg));
  if (allTransient) {
    throw new Error('Máy chủ Gemini miễn phí của Google đang quá tải tạm thời (503). Key của bạn không bị lỗi — hãy đợi 10–15 giây bấm thử lại, hoặc bấm nút "Quét chữ OCR miễn phí" ngay bên cạnh.');
  }
  const last = errors[errors.length - 1];
  throw new Error(last ? `${last.model}: ${last.msg}` : 'Không thể kết nối Gemini Interactions API.');
}

/**
 * Dùng Gemini 4 (Interactions API) đọc trực tiếp file PDF scan/ảnh:
 * - Tự động bỏ qua phần Tự luận (khi mcqOnly = true)
 * - Giữ chuẩn công thức Toán/Lý ($...$) và code
 * - Tự giải đáp án & giải thích nếu file đề chưa đánh dấu đáp án (khi autoSolve = true)
 */
export async function extractMcqFromPdfWithGemini({
  file,
  subjectId,
  chapterId,
  mcqOnly = true,
  autoSolve = true,
  apiKey,
  onStatus = () => {}
}) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('Vui lòng nhập Gemini API Key để đọc file PDF dạng ảnh.');
  if (!file) throw new Error('Chưa có file PDF để xử lý.');
  if (file.size > 18 * 1024 * 1024) {
    throw new Error('File PDF vượt quá 18MB. Hãy tách bớt trang hoặc dùng chế độ Quét OCR.');
  }

  const buf = await file.arrayBuffer();
  const base64Data = arrayBufferToBase64(buf);

  const instruction = [
    `Hãy đọc toàn bộ file PDF đề thi tiếng Việt đính kèm.`,
    mcqOnly
      ? `QUAN TRỌNG: CHỈ trích xuất các câu hỏi TRẮC NGHIỆM (có các lựa chọn A/B/C/D hoặc a/b/c/d). BỎ QUA hoàn toàn phần Tự luận (ví dụ "Phần 2: Tự luận", các câu yêu cầu tính/trình bày không có 4 đáp án A/B/C/D), bỏ qua số trang và tiêu đề trang web.`
      : `Trích xuất toàn bộ câu hỏi trong tài liệu.`,
    `NHẬN DIỆN HÌNH ẢNH / ĐỒ THỊ / SƠ ĐỒ: Nếu câu hỏi nào có hình vẽ, đồ thị, mạch điện hoặc sơ đồ đi kèm (ví dụ "Hình 1", "Hình 2", "đồ thị dưới đây"), hãy đặt "hasFigureRef": true VÀ trả thêm "figureBox" gồm số trang PDF (page >= 1) và khung tọa độ [ymin, xmin, ymax, xmax] chuẩn hóa 0..1000 (góc trên trái là 0,0; dưới phải là 1000,1000) bao trọn hình vẽ và nhãn trục/chú thích hình. Nếu câu chỉ có chữ thì không cần figureBox.`,
    `Công thức toán/lý/hóa viết bằng LaTeX trong $...$ (ví dụ $m^2/s^2$, $V_1$, $30^\\circ$). Đoạn code bọc trong \`\`\`c ... \`\`\`.`,
    autoSolve
      ? `Nếu file PDF đã có đánh dấu/bảng đáp án thì lấy đúng đáp án đó. Nếu file PDF CHƯA có đáp án, hãy tự giải chính xác từng câu và điền "correctIndices", đồng thời viết "explanation" ngắn gọn, đặt "hasMarkedAnswer": true.`
      : `Nếu file PDF có đánh dấu đáp án hoặc bảng đáp án cuối đề thì điền "correctIndices" và "hasMarkedAnswer": true; nếu chưa có đáp án thì đặt "correctIndices": [0] và "hasMarkedAnswer": false.`
  ].join('\n');

  const responseSchema = {
    type: 'object',
    properties: {
      skippedEssayCount: { type: 'integer' },
      questions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            sourceNumber: { type: 'integer' },
            type: { type: 'string', enum: ['single', 'multiple'] },
            prompt: { type: 'string' },
            options: { type: 'array', items: { type: 'string' } },
            correctIndices: { type: 'array', items: { type: 'integer' } },
            hasMarkedAnswer: { type: 'boolean' },
            explanation: { type: 'string' },
            hasFigureRef: { type: 'boolean' },
            figureBox: {
              type: 'object',
              properties: {
                page: { type: 'integer' },
                ymin: { type: 'integer' },
                xmin: { type: 'integer' },
                ymax: { type: 'integer' },
                xmax: { type: 'integer' }
              },
              required: ['page', 'ymin', 'xmin', 'ymax', 'xmax']
            },
            difficulty: { type: 'string', enum: ['easy', 'medium', 'hard'] }
          },
          required: ['prompt', 'options', 'correctIndices']
        }
      }
    },
    required: ['questions']
  };

  const parsed = await callGeminiInteractionsJson({
    apiKey: key,
    systemInstruction: 'Bạn là trợ lý trích xuất đề thi trắc nghiệm đại học chính xác. Chỉ xuất JSON đúng schema.',
    input: [
      { type: 'document', data: base64Data, mime_type: 'application/pdf' },
      { type: 'text', text: instruction }
    ],
    responseSchema,
    onStatus
  });

  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.questions) ? parsed.questions : [];
  if (list.length === 0) {
    throw new Error('Gemini không tìm thấy câu trắc nghiệm nào trong file PDF này.');
  }

  let questions = list
    .filter(item => item && item.prompt && Array.isArray(item.options) && item.options.length >= 2)
    .map((item, idx) => {
      const opts = item.options.slice(0, 6).map(o => String(o).trim()).filter(Boolean);
      let correct = Array.isArray(item.correctIndices)
        ? item.correctIndices.map(Number).filter(i => Number.isInteger(i) && i >= 0 && i < opts.length)
        : [0];
      if (correct.length === 0) correct = [0];
      const prompt = String(item.prompt).trim();
      const needsAnswer = !autoSolve && item.hasMarkedAnswer === false;
      const box = item.figureBox && typeof item.figureBox === 'object' ? item.figureBox : null;
      return {
        subjectId,
        chapterId: chapterId || 'general',
        type: correct.length > 1 || item.type === 'multiple' ? 'multiple' : 'single',
        prompt,
        imageUrl: '',
        options: opts,
        correctIndices: [...new Set(correct)].sort((a, b) => a - b),
        explanation: String(item.explanation || '').trim(),
        difficulty: ['easy', 'medium', 'hard'].includes(item.difficulty) ? item.difficulty : 'medium',
        needsAnswer,
        sourceNumber: Number(item.sourceNumber) || idx + 1,
        hasFigureRef: Boolean(item.hasFigureRef || box) || /\b(?:Hình|Đồ thị|Sơ đồ|Bản vẽ|Figure|Fig\.)\s*\d*\b/i.test(prompt),
        figureBox: box
      };
    });

  let croppedCount = 0;
  try {
    onStatus('Đang tự cắt hình ảnh từ PDF...');
    const cropRes = await cropFiguresFromPdf(file, questions);
    questions = cropRes.questions;
    croppedCount = cropRes.croppedCount;
  } catch (err) {
    console.warn('Auto figure crop skipped:', err);
  }

  return {
    questions,
    warnings: [],
    skippedEssayCount: Number(parsed?.skippedEssayCount) || 0,
    croppedCount,
    extractedText: '',
    sourceType: 'pdf-gemini',
    isScannedPdf: false
  };
}

export function compressCanvasToDataUrl(sourceCanvas, maxWidth = 760) {
  let target = sourceCanvas;
  if (sourceCanvas.width > maxWidth) {
    const scale = maxWidth / sourceCanvas.width;
    const resized = document.createElement('canvas');
    resized.width = Math.round(sourceCanvas.width * scale);
    resized.height = Math.round(sourceCanvas.height * scale);
    const rCtx = resized.getContext('2d');
    rCtx.fillStyle = '#ffffff';
    rCtx.fillRect(0, 0, resized.width, resized.height);
    rCtx.drawImage(sourceCanvas, 0, 0, resized.width, resized.height);
    target = resized;
  }
  const webp = target.toDataURL('image/webp', 0.84);
  if (webp.startsWith('data:image/webp')) return webp;
  return target.toDataURL('image/jpeg', 0.84);
}

export async function compressImageFileToDataUrl(file, maxWidth = 760) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Không thể đọc file ảnh này.'));
      image.src = url;
    });
    const scale = img.width > maxWidth ? maxWidth / img.width : 1;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return compressCanvasToDataUrl(canvas, maxWidth);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function isValidFigureBox(box, numPages) {
  if (!box) return false;
  const page = Number(box.page);
  const ymin = Number(box.ymin);
  const xmin = Number(box.xmin);
  const ymax = Number(box.ymax);
  const xmax = Number(box.xmax);
  return (
    Number.isFinite(page) && page >= 1 && page <= numPages &&
    Number.isFinite(xmin) && Number.isFinite(xmax) && xmax > xmin && xmin >= 0 && xmax <= 1000 &&
    Number.isFinite(ymin) && Number.isFinite(ymax) && ymax > ymin && ymin >= 0 && ymax <= 1000
  );
}

export async function cropFiguresFromPdf(file, questions) {
  if (!window.pdfjsLib || typeof window.pdfjsLib.getDocument !== 'function') {
    return { questions, croppedCount: 0 };
  }
  const hasAnyBox = questions.some(q => q.figureBox && Number(q.figureBox.page) >= 1);
  if (!hasAnyBox) {
    return { questions, croppedCount: 0 };
  }

  window.pdfjsLib.GlobalWorkerOptions.workerSrc =
    'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';

  const buf = await file.arrayBuffer();
  const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
  const pageCanvasCache = new Map();
  let croppedCount = 0;

  const updated = [];
  for (const q of questions) {
    const box = q.figureBox;
    if (!isValidFigureBox(box, pdf.numPages)) {
      updated.push(q);
      continue;
    }

    const pageNum = Math.round(Number(box.page));
    let pageCanvas = pageCanvasCache.get(pageNum);
    if (!pageCanvas) {
      const page = await pdf.getPage(pageNum);
      const viewport = page.getViewport({ scale: 2.0 });
      pageCanvas = document.createElement('canvas');
      pageCanvas.width = Math.ceil(viewport.width);
      pageCanvas.height = Math.ceil(viewport.height);
      const ctx = pageCanvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      pageCanvasCache.set(pageNum, pageCanvas);
    }

    const pw = pageCanvas.width;
    const ph = pageCanvas.height;
    const rawX = (Number(box.xmin) / 1000) * pw;
    const rawY = (Number(box.ymin) / 1000) * ph;
    const rawW = ((Number(box.xmax) - Number(box.xmin)) / 1000) * pw;
    const rawH = ((Number(box.ymax) - Number(box.ymin)) / 1000) * ph;

    // Thêm viền đệm nhẹ 1.5% để không bị cắt sát nhãn trục tọa độ
    const padX = Math.round(pw * 0.015);
    const padY = Math.round(ph * 0.015);
    const sx = Math.max(0, Math.floor(rawX - padX));
    const sy = Math.max(0, Math.floor(rawY - padY));
    const ex = Math.min(pw, Math.ceil(rawX + rawW + padX));
    const ey = Math.min(ph, Math.ceil(rawY + rawH + padY));
    const sw = ex - sx;
    const sh = ey - sy;

    if (sw >= 16 && sh >= 16) {
      const cropCanvas = document.createElement('canvas');
      cropCanvas.width = sw;
      cropCanvas.height = sh;
      const cCtx = cropCanvas.getContext('2d');
      cCtx.drawImage(pageCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
      const imageUrl = compressCanvasToDataUrl(cropCanvas, 760);
      croppedCount++;
      updated.push({ ...q, imageUrl });
    } else {
      updated.push(q);
    }
  }

  return { questions: updated, croppedCount };
}

export async function importQuestionsFromFile(file, subjectId, chapterId, options = { mcqOnly: true }) {
  const name = String(file?.name || '').toLowerCase();
  const ext = name.includes('.') ? name.split('.').pop() : '';

  if (ext === 'doc') {
    throw new Error('Định dạng .doc cũ chưa được hỗ trợ trực tiếp trên trình duyệt. Bạn mở file bằng Word rồi "Save As -> .docx" và tải lên lại nhé.');
  }

  if (ext === 'docx') {
    const buf = await file.arrayBuffer();
    return parseDocxArrayBuffer(buf, subjectId, chapterId, options);
  }

  if (ext === 'xlsx' || ext === 'xls' || ext === 'csv') {
    const buf = await file.arrayBuffer();
    return parseSpreadsheetArrayBuffer(buf, subjectId, chapterId);
  }

  if (ext === 'pdf') {
    const buf = await file.arrayBuffer();
    return parsePdfArrayBuffer(buf, subjectId, chapterId, options);
  }

  if (ext === 'txt' || ext === 'md' || ext === 'text') {
    const text = await file.text();
    const parsed = parseBulkQuestions(text, subjectId, chapterId, options);
    return {
      ...parsed,
      extractedText: text,
      sourceType: 'text'
    };
  }

  if (['png', 'jpg', 'jpeg', 'webp'].includes(ext)) {
    return {
      questions: [],
      warnings: [],
      skippedEssayCount: 0,
      extractedText: '',
      sourceType: 'image',
      isImageFile: true
    };
  }

  throw new Error(`Chưa hỗ trợ định dạng ".${ext}". Hãy chọn file .docx, .pdf, .xlsx, .csv, .txt hoặc ảnh .png/.jpg.`);
}

/* ==================== GEMINI AI GENERATOR ==================== */

export async function generateQuestionsWithGemini({
  curriculumText,
  subjectName,
  chapterName,
  subjectId,
  chapterId,
  count = 5,
  difficulty = 'medium',
  apiKey
}) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('Vui lòng nhập Gemini API Key trước.');
  const content = String(curriculumText || '').trim();
  if (content.length < 30) throw new Error('Nội dung giáo trình quá ngắn (cần tối thiểu ~30 ký tự).');

  const safeCount = Math.min(20, Math.max(1, Number(count) || 5));
  const diffLabel = difficulty === 'easy' ? 'Dễ (nhớ khái niệm)' : difficulty === 'hard' ? 'Khó (vận dụng, phân tích, bẫy)' : 'Trung bình (hiểu & áp dụng)';

  const systemPrompt = [
    `Bạn là giảng viên Công nghệ thông tin tại Đại học Phenikaa.`,
    `Hãy tạo ĐÚNG ${safeCount} câu hỏi trắc nghiệm tiếng Việt dựa CHẶT CHẼ vào đoạn giáo trình dưới đây.`,
    `Môn học: ${subjectName || 'Đại học'}. Chương/Chủ đề: ${chapterName || 'Tổng hợp'}.`,
    `Độ khó ưu tiên: ${diffLabel}.`,
    `Nếu có đoạn mã nguồn, bọc trong markdown \`\`\`c ... \`\`\`. Nếu có công thức toán, bọc trong $...$ hoặc $$...$$.`,
    `Giáo trình đầu vào:\n"""\n${content.slice(0, 24000)}\n"""`
  ].join('\n');

  const responseSchema = {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['single', 'multiple'] },
            prompt: { type: 'string' },
            options: { type: 'array', items: { type: 'string' } },
            correctIndices: { type: 'array', items: { type: 'integer' } },
            explanation: { type: 'string' },
            difficulty: { type: 'string', enum: ['easy', 'medium', 'hard'] }
          },
          required: ['prompt', 'options', 'correctIndices']
        }
      }
    },
    required: ['questions']
  };

  const parsed = await callGeminiInteractionsJson({
    apiKey: key,
    systemInstruction: 'Chỉ trả về JSON hợp lệ theo schema.',
    input: systemPrompt,
    responseSchema
  });

  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.questions) ? parsed.questions : [];
  if (list.length === 0) {
    throw new Error('AI không tạo được câu hỏi hợp lệ từ nội dung này.');
  }

  return list
    .filter(item => item && item.prompt && Array.isArray(item.options) && item.options.length >= 2)
    .map(item => {
      const opts = item.options.slice(0, 6).map(o => String(o).trim()).filter(Boolean);
      let correct = Array.isArray(item.correctIndices)
        ? item.correctIndices.map(Number).filter(i => Number.isInteger(i) && i >= 0 && i < opts.length)
        : [0];
      if (correct.length === 0) correct = [0];
      return {
        subjectId,
        chapterId: chapterId || 'general',
        type: correct.length > 1 || item.type === 'multiple' ? 'multiple' : 'single',
        prompt: String(item.prompt).trim(),
        imageUrl: '',
        options: opts,
        correctIndices: [...new Set(correct)].sort((a, b) => a - b),
        explanation: String(item.explanation || '').trim(),
        difficulty: ['easy', 'medium', 'hard'].includes(item.difficulty) ? item.difficulty : difficulty
      };
    });
}
