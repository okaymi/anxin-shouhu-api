module.exports = async function handler(req, res) {
  // 允許 GitHub Pages 或本機 HTML 跨域呼叫
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();

  // 數字 OCR 唔需要廣東話對話能力，優先用 openrouter/free 自動分派當刻有空位嘅免費視覺模型，再加四層後備
  const VISION_MODELS = [
    'openrouter/free',
    'nvidia/nemotron-nano-12b-v2-vl:free',
    'nvidia/nemotron-3.5-super-vl:free',
    'google/gemma-4-31b-it:free',
    'google/gemma-4-26b-a4b-it:free'
  ];

  // 方便用瀏覽器直接開 /api/bp-ocr 檢查部署同 Key 狀態
  if (req.method === 'GET') {
    return res.status(200).json({
      status: 'ok',
      hasApiKey: Boolean(process.env.OPENROUTER_API_KEY),
      models: VISION_MODELS,
      message: '安心守護血壓計影相 OCR 後端（思考模型兼容＋自動視覺路由版）正常運作中'
    });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ detected: false, reason: 'Vercel 環境變數未設定 OPENROUTER_API_KEY' });
  }

  const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
  const { imageDataUrl } = body;

  if (!imageDataUrl || typeof imageDataUrl !== 'string' || !imageDataUrl.startsWith('data:image/')) {
    return res.status(400).json({ detected: false, reason: '未收到有效相片資料' });
  }

  // 用英文清晰規則令所有視覺模型（包括 NVIDIA / OpenRouter 免費視覺模型）穩定輸出純 JSON
  const ocrPrompt = `You are an expert OCR reader for digital blood pressure monitor LCD screens (7-segment digits).
Inspect this photo strictly:
1. Check if a digital blood pressure monitor screen with clear SYS (systolic), DIA (diastolic), and PUL/PULSE (heart rate) numbers is visible.
   - If the image is blank, too dark, heavily glared/blurry, or NOT a blood pressure monitor, NEVER guess. Reply ONLY with JSON:
   {"detected": false, "reason": "簡短繁體廣東話說明原因"}
2. Typical top-to-bottom layout on home BP monitors:
   - SYS (upper pressure): top largest number (typically 90-200, MUST be greater than DIA).
   - DIA (lower pressure): middle large number (typically 50-120).
   - PULSE (heart rate / min): bottom smaller number (typically 45-130).
3. IGNORE clock time (e.g., 10:43), date (e.g., 12/11), memory slot (e.g., M1, M12), battery icon, and kPa readings (use mmHg integers only).
4. Carefully distinguish 7-segment digits (0, 3, 5, 6, 8, 9).
5. Output ONLY raw JSON (no markdown, no explanation, no <think> tags):
{"detected": true, "note": "brief top/mid/bottom check", "sys": 120, "dia": 80, "pulse": 72}`;

  function extractJson(raw) {
    const cleaned = String(raw || '')
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .replace(/```json|```/gi, '')
      .trim();
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]);
    } catch (e) {
      return null;
    }
  }

  async function callVisionModel(model, useReasoningConfig) {
    const payload = {
      model,
      temperature: 0.1,
      // 調高至 2048，避免思考型視覺模型食晒配額導致回傳空白
      max_tokens: 2048,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: ocrPrompt },
            { type: 'image_url', image_url: { url: imageDataUrl } }
          ]
        }
      ]
    };

    if (useReasoningConfig) {
      payload.reasoning = { effort: 'low', exclude: true };
    }

    return await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
        'HTTP-Referer': 'https://anxin-shouhu.vercel.app',
        'X-Title': 'Anxin Shouhu BP OCR'
      },
      body: JSON.stringify(payload)
    });
  }

  const errors = [];

  for (const model of VISION_MODELS) {
    try {
      let resp = await callVisionModel(model, true);

      // 若個別免費視覺節點不支援 reasoning 參數（回傳 400），自動不帶 reasoning 重試一次
      if (resp.status === 400) {
        resp = await callVisionModel(model, false);
      }

      if (!resp.ok) {
        let errDetail = '';
        try {
          const errJson = await resp.json();
          errDetail = errJson?.error?.message || '';
        } catch (e) {}
        errors.push(`${model}: HTTP ${resp.status}${errDetail ? ' ' + errDetail.slice(0, 80) : ''}`);
        continue;
      }

      const data = await resp.json();
      const raw = data?.choices?.[0]?.message?.content || '';
      const parsed = extractJson(raw);

      if (!parsed || typeof parsed.detected !== 'boolean') {
        errors.push(`${model}: invalid JSON (${String(raw).slice(0, 60)})`);
        continue;
      }

      if (parsed.detected) {
        const sys = parseInt(parsed.sys, 10);
        const dia = parseInt(parsed.dia, 10);
        const pulse = parseInt(parsed.pulse, 10);
        if (!(sys >= 60 && sys <= 260 && dia >= 30 && dia <= 180 && sys > dia && pulse >= 30 && pulse <= 220)) {
          return res.status(200).json({
            detected: false,
            reason: `辨識數值超出合理範圍（${parsed.sys}/${parsed.dia}，心跳 ${parsed.pulse}），請重新對準拍攝`,
            modelUsed: data.model || model
          });
        }
        return res.status(200).json({
          detected: true,
          sys,
          dia,
          pulse,
          note: parsed.note || '',
          modelUsed: data.model || model
        });
      }

      return res.status(200).json({
        detected: false,
        reason: parsed.reason || '相片中未見到清晰的血壓計螢幕讀數',
        modelUsed: data.model || model
      });
    } catch (err) {
      errors.push(`${model}: ${err.message}`);
    }
  }

  // 回傳 200 + 詳細錯誤清單，方便直接喺網頁右側 AI 日誌睇清每個模型失敗原因
  return res.status(200).json({
    detected: false,
    reason: `所有免費視覺模型暫時繁忙或無法讀取（${errors.slice(0, 2).join('；')}）`,
    debugErrors: errors
  });
};
