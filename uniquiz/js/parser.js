/**
 * Bộ phân tích câu hỏi trắc nghiệm tiếng Việt hàng loạt (Bulk Paste)
 * và bộ sinh câu hỏi từ giáo trình Phenikaa bằng Google Gemini API.
 */

const LETTER_TO_INDEX = { A: 0, B: 1, C: 2, D: 3, E: 4, F: 5 };

function normalizeDifficulty(val) {
  const s = String(val || '').trim().toLowerCase();
  if (s.includes('dễ') || s === 'easy') return 'easy';
  if (s.includes('khó') || s === 'hard') return 'hard';
  return 'medium';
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
    // Chỉ tách khi gặp header mới và block hiện tại đã có dấu hiệu đáp án hoặc nội dung đủ dài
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

  // Nếu không có prefix "Câu 1:" mà tách bằng dòng trống kép
  if (blocks.length === 1 && !headerRegex.test(blocks[0].split('\n')[0].trim())) {
    const splitByBlank = text.split(/\n\s*\n(?=(?:[^\n]*\n){1,})/).map(s => s.trim()).filter(Boolean);
    if (splitByBlank.length > 1) return splitByBlank;
  }

  return blocks;
}

export function parseBulkQuestions(rawText, subjectId, chapterId) {
  const blocks = splitIntoQuestionBlocks(rawText);
  const questions = [];
  const warnings = [];

  blocks.forEach((block, blockIdx) => {
    const lines = block.split('\n');
    const promptLines = [];
    const options = [];
    const starredIndices = [];
    let explicitCorrectIndices = null;
    const explanationLines = [];
    let difficulty = 'medium';

    let section = 'prompt'; // 'prompt' | 'option' | 'explanation'
    let inCodeFence = false;

    for (const rawLine of lines) {
      const line = rawLine.trimEnd();
      const trimmed = line.trim();
      if (trimmed.startsWith('```')) {
        inCodeFence = !inCodeFence;
      }

      if (!inCodeFence) {
        // Kiểm tra dòng Đáp án:
        const ansMatch = trimmed.match(/^(?:Đáp\s*án(?:\s*đúng)?|Answer|Ans|Key|ĐA)\s*[:\-]\s*(.+)$/i);
        if (ansMatch) {
          const letters = ansMatch[1].toUpperCase().match(/\b[A-F]\b/g) || ansMatch[1].toUpperCase().match(/[A-F]/g);
          if (letters && letters.length > 0) {
            explicitCorrectIndices = [...new Set(letters.map(l => LETTER_TO_INDEX[l]).filter(idx => idx !== undefined))];
          }
          section = 'meta';
          continue;
        }

        // Kiểm tra dòng Giải thích:
        const expMatch = trimmed.match(/^(?:Giải\s*thích|Ghi\s*chú|Explanation|Explain|Note)\s*[:\-]\s*(.*)$/i);
        if (expMatch) {
          section = 'explanation';
          if (expMatch[1].trim()) explanationLines.push(expMatch[1].trim());
          continue;
        }

        // Kiểm tra dòng Độ khó:
        const diffMatch = trimmed.match(/^(?:Mức\s*độ|Độ\s*khó|Difficulty)\s*[:\-]\s*(.+)$/i);
        if (diffMatch) {
          difficulty = normalizeDifficulty(diffMatch[1]);
          section = 'meta';
          continue;
        }

        // Kiểm tra dòng lựa chọn: A. ..., *A. ..., A) ..., [x] A. ...
        const optMatch = trimmed.match(/^(\*)?\s*([A-Fa-f])\s*[.):]\s+(.+)$/);
        if (optMatch) {
          const isStarred = Boolean(optMatch[1]);
          const letter = optMatch[2].toUpperCase();
          const expectedIdx = LETTER_TO_INDEX[letter];
          // Tránh nhận nhầm câu văn tình cờ bắt đầu bằng chữ cái nếu thứ tự nhảy cóc vô lý trước khi có option nào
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
    prompt = prompt.replace(/^(?:Câu(?:\s+hỏi)?|Bài|Question|Q)\s*\d+\s*[:.)\-]\s*/i, '');
    prompt = prompt.replace(/^\d+\s*[.)]\s+/, '').trim();

    if (!prompt || options.length < 2) {
      warnings.push(`Khối #${blockIdx + 1} thiếu nội dung câu hỏi hoặc có ít hơn 2 đáp án (${prompt.slice(0, 45)}...).`);
      return;
    }

    let correctIndices = explicitCorrectIndices && explicitCorrectIndices.length > 0
      ? explicitCorrectIndices.filter(i => i >= 0 && i < options.length)
      : starredIndices.filter(i => i >= 0 && i < options.length);

    if (!correctIndices || correctIndices.length === 0) {
      correctIndices = [0];
      warnings.push(`Câu "${prompt.slice(0, 40)}..." chưa ghi đáp án đúng — tạm gán đáp án A (bạn hãy kiểm tra lại).`);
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
      difficulty
    });
  });

  return { questions, warnings };
}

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
