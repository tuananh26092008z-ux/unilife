/**
 * Bộ phân tích & nhập câu hỏi trắc nghiệm đa định dạng cho UniQuiz:
 * - Văn bản / Dán hàng loạt (hỗ trợ đáp án trên 1 dòng, bảng đáp án cuối file, *đánh dấu)
 * - Word (.docx) tự nhận diện đáp án in đậm / gạch chân
 * - Excel / CSV (.xlsx, .xls, .csv)
 * - PDF (.pdf)
 * - Sinh câu hỏi từ giáo trình bằng Google Gemini AI
 */

const LETTER_TO_INDEX = { A: 0, B: 1, C: 2, D: 3, E: 4, F: 5 };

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
    if (/^(?:#+\s*)?(?:BẢNG\s+ĐÁP\s+ÁN|ĐÁP\s+ÁN(?:\s+THAM\s+KHẢO|\s+CHI\s+TIẾT)?|ANSWER\s*KEY|KEY)\s*:?\s*$/i.test(t)) {
      keyHeaderIdx = i;
      break;
    }
  }

  const keyMap = new Map();
  if (keyHeaderIdx < 0) {
    return { bodyText: text, keyMap };
  }

  const tailLines = lines.slice(keyHeaderIdx + 1).join(' ');
  const pairRegex = /(?:Câu\s*)?(\d{1,4})\s*(?:[:.\-\/\s])\s*([A-Fa-f](?:\s*[,;&+]\s*[A-Fa-f])*)|(\d{1,4})([A-Fa-f])(?=\s|$|[,;|])/gi;
  let m;
  while ((m = pairRegex.exec(tailLines)) !== null) {
    const num = Number(m[1] || m[3]);
    const lettersRaw = (m[2] || m[4] || '').toUpperCase();
    const indices = [...new Set((lettersRaw.match(/[A-F]/g) || []).map(l => LETTER_TO_INDEX[l]).filter(v => v !== undefined))];
    if (num > 0 && indices.length > 0) {
      keyMap.set(num, indices);
    }
  }

  if (keyMap.size === 0) {
    return { bodyText: text, keyMap };
  }

  return {
    bodyText: lines.slice(0, keyHeaderIdx).join('\n').trim(),
    keyMap
  };
}

/**
 * Tách các lựa chọn viết trên cùng 1 dòng, ví dụ:
 * "A. Java   B. Python   C. C++   D. Go" -> thành 4 dòng riêng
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
  const headerRegex = /^(?:Câu(?:\s+hỏi)?|Bài|Question|Q)\s*\d+\s*[:.)\-]|\d+\s*[.)]\s+\S/i;

  const blocks = [];
  let current = [];
  let inCodeFence = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('```')) {
      inCodeFence = !inCodeFence;
    }

    const isNewHeader = !inCodeFence && headerRegex.test(trimmed);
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

  if (blocks.length === 1 && !headerRegex.test(blocks[0].split('\n')[0].trim())) {
    const splitByBlank = text.split(/\n\s*\n(?=(?:[^\n]*\n){1,})/).map(s => s.trim()).filter(Boolean);
    if (splitByBlank.length > 1) return splitByBlank;
  }

  return blocks;
}

export function parseBulkQuestions(rawText, subjectId, chapterId) {
  const { bodyText, keyMap } = extractTrailingAnswerKey(rawText);
  const blocks = splitIntoQuestionBlocks(bodyText);
  const questions = [];
  const warnings = [];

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
    const qNumMatch = prompt.match(/^(?:Câu(?:\s+hỏi)?|Bài|Question|Q)\s*(\d+)\s*[:.)\-]/i) || prompt.match(/^(\d+)\s*[.)]\s+/);
    if (qNumMatch) {
      detectedQNum = Number(qNumMatch[1]);
    }

    prompt = prompt.replace(/^(?:Câu(?:\s+hỏi)?|Bài|Question|Q)\s*\d+\s*[:.)\-]\s*/i, '');
    prompt = prompt.replace(/^\d+\s*[.)]\s+/, '').trim();

    if (!prompt || options.length < 2) {
      warnings.push(`Khối #${blockIdx + 1} thiếu nội dung câu hỏi hoặc có ít hơn 2 đáp án (${prompt.slice(0, 45)}...).`);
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
      warnings.push(`Câu "${prompt.slice(0, 40)}..." chưa có đáp án — tạm đặt A (bạn có thể bấm chọn lại bên dưới).`);
    }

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
      needsAnswer
    });
  });

  return { questions, warnings };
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

export async function parseDocxArrayBuffer(arrayBuffer, subjectId, chapterId) {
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

  const headerRegex = /^(?:Câu(?:\s+hỏi)?|Bài|Question|Q)\s*\d+\s*[:.)\-]|\d+\s*[.)]\s+\S/i;
  const optRegex = /^([A-Fa-f])\s*[.):]\s+(.+)$/;

  const grouped = [];
  let curGroup = [];
  for (const item of linesMeta) {
    const expanded = expandInlineOptionsLine(item.text);
    if (expanded.length > 1) {
      expanded.forEach(subLine => {
        if (headerRegex.test(subLine) && curGroup.length > 0) {
          grouped.push(curGroup);
          curGroup = [];
        }
        curGroup.push({ text: subLine, marked: false });
      });
    } else {
      if (headerRegex.test(item.text) && curGroup.length > 0) {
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
  const parsed = parseBulkQuestions(extractedText, subjectId, chapterId);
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
    return { questions: [], warnings: ['File Excel/CSV không có sheet dữ liệu nào.'], extractedText: '', sourceType: 'spreadsheet' };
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
      warnings.push(`Dòng ${rowIdx + 2} ("${prompt.slice(0, 35)}...") chưa rõ đáp án đúng — tạm đặt A.`);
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
      needsAnswer
    });
  });

  return {
    questions,
    warnings,
    extractedText: '',
    sourceType: 'spreadsheet'
  };
}

export async function parsePdfArrayBuffer(arrayBuffer, subjectId, chapterId) {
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
    const lines = [];
    let currentY = null;
    let lineBuf = [];

    for (const item of content.items) {
      if (!item.str) continue;
      const y = Math.round(item.transform?.[5] ?? 0);
      if (currentY !== null && Math.abs(y - currentY) > 4) {
        const joined = lineBuf.join(' ').replace(/\s+/g, ' ').trim();
        if (joined) lines.push(joined);
        lineBuf = [];
      }
      currentY = y;
      lineBuf.push(item.str);
    }
    if (lineBuf.length > 0) {
      const joined = lineBuf.join(' ').replace(/\s+/g, ' ').trim();
      if (joined) lines.push(joined);
    }
    pageTexts.push(lines.join('\n'));
  }

  const extractedText = pageTexts.join('\n');
  const parsed = parseBulkQuestions(extractedText, subjectId, chapterId);
  return {
    ...parsed,
    extractedText,
    sourceType: 'pdf'
  };
}

export async function importQuestionsFromFile(file, subjectId, chapterId) {
  const name = String(file?.name || '').toLowerCase();
  const ext = name.includes('.') ? name.split('.').pop() : '';

  if (ext === 'doc') {
    throw new Error('Định dạng .doc cũ chưa được hỗ trợ trực tiếp trên trình duyệt. Bạn mở file bằng Word rồi "Save As -> .docx" và tải lên lại nhé.');
  }

  if (ext === 'docx') {
    const buf = await file.arrayBuffer();
    return parseDocxArrayBuffer(buf, subjectId, chapterId);
  }

  if (ext === 'xlsx' || ext === 'xls' || ext === 'csv') {
    const buf = await file.arrayBuffer();
    return parseSpreadsheetArrayBuffer(buf, subjectId, chapterId);
  }

  if (ext === 'pdf') {
    const buf = await file.arrayBuffer();
    return parsePdfArrayBuffer(buf, subjectId, chapterId);
  }

  if (ext === 'txt' || ext === 'md' || ext === 'text') {
    const text = await file.text();
    const parsed = parseBulkQuestions(text, subjectId, chapterId);
    return {
      ...parsed,
      extractedText: text,
      sourceType: 'text'
    };
  }

  throw new Error(`Chưa hỗ trợ định dạng ".${ext}". Hãy chọn file .docx, .pdf, .xlsx, .csv hoặc .txt.`);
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
    `Trả về JSON array hợp lệ (không markdown ngoài JSON), mỗi phần tử có cấu trúc:`,
    `{`,
    `  "type": "single" hoặc "multiple",`,
    `  "prompt": "Nội dung câu hỏi rõ ràng",`,
    `  "options": ["Đáp án 0", "Đáp án 1", "Đáp án 2", "Đáp án 3"],`,
    `  "correctIndices": [0],`,
    `  "explanation": "Giải thích ngắn gọn tại sao đáp án đó đúng theo giáo trình",`,
    `  "difficulty": "${difficulty}"`,
    `}`,
    `Giáo trình đầu vào:\n"""\n${content.slice(0, 24000)}\n"""`
  ].join('\n');

  const models = ['gemini-2.5-flash', 'gemini-2.0-flash'];
  let lastError = null;

  for (const model of models) {
    const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': key
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: systemPrompt }] }],
        generationConfig: {
          temperature: 0.3,
          responseMimeType: 'application/json'
        }
      })
    });

    if (!resp.ok) {
      const errJson = await resp.json().catch(() => ({}));
      lastError = new Error(errJson?.error?.message || `HTTP ${resp.status}`);
      continue;
    }

    const json = await resp.json();
    const parts = json?.candidates?.[0]?.content?.parts || [];
    const textPart = parts.find(p => !p.thought && p.text) || parts[parts.length - 1];
    if (!textPart || !textPart.text) {
      lastError = new Error('Gemini không trả về nội dung.');
      continue;
    }

    let cleaned = textPart.text.trim();
    cleaned = cleaned.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```$/i, '').trim();
    const parsed = JSON.parse(cleaned);
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.questions) ? parsed.questions : [];
    if (list.length === 0) {
      lastError = new Error('AI không tạo được câu hỏi hợp lệ từ nội dung này.');
      continue;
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

  throw lastError || new Error('Không thể kết nối Gemini API.');
}
