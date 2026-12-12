module.exports = async function handler(req, res) {
  // 允許 GitHub Pages 或本機 HTML 跨域呼叫
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();

  // 方便用瀏覽器直接開 /api/bp-ocr 檢查部署同 Key 狀態
  if (req.method === 'GET') {
    return res.status(200).json({
      status: 'ok',
      hasApiKey: Boolean(process.env.OPENROUTER_API_KEY),
      message: '安心守護血壓計影相 OCR 後端（高精度版）正常運作中'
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

  // 後端鎖定高精度七段數碼管 LCD 專用提示詞（忽略時鐘、日期、記憶組號及 kPa）
  const ocrPrompt = `你係專業電子血壓計螢幕（七段數碼管 LCD）OCR 辨識助手。請按以下步驟嚴格檢查相片：
1. 確認相片內是否清晰見到血壓計螢幕。如屬空白、過暗、嚴重反光遮擋數字，或根本非血壓計（例如風景、截圖、其他物件），絕對不可估數或作數，必須回覆：
{"detected": false, "reason": "簡短粵語說明原因"}
2. 辨識位置規則（絕大多數香港家用血壓計由上至下排列）：
   - 上壓（SYS / 收縮壓）：螢幕最上方最大組數字（通常 90–200，必然大於下壓）。
   - 下壓（DIA / 舒張壓）：中間大組數字（通常 50–120）。
   - 心跳（PUL / 脈搏 / MIN）：最下方較細組數字（通常 45–130）。
3. 必須忽略螢幕角落嘅時間（如 10:43）、日期（如 12/11）、記憶組號（如 M1、M12）、電池圖示及 kPa 數值（只取 mmHg 整數）。
4. 仔細分辨七段數字 0、3、5、6、8、9 嘅每一劃是否亮起或陰影。
5. 只輸出純 JSON（唔好加 markdown），先喺 note 簡述睇到嘅三行排版，再填整數：
{"detected": true, "note": "上行SYS/中行DIA/下行PUL位置確認", "sys": 整數, "dia": 整數, "pulse": 整數}`;

  // 高精度 31B 模型排第一，配合三層免費視覺後備
  const VISION_MODELS = [
    'google/gemma-4-31b-it:free',
    'nvidia/nemotron-3.5-super-vl:free',
    'google/gemma-4-26b-a4b-it:free',
    'openrouter/free'
  ];

  let lastError = 'All vision models failed';

  for (const model of VISION_MODELS) {
    try {
      const resp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`,
          'HTTP-Referer': 'https://anxin-shouhu.vercel.app',
          'X-Title': 'Anxin Shouhu BP OCR'
        },
        body: JSON.stringify({
          model,
          temperature: 0.1,
          max_tokens: 450,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: ocrPrompt },
                { type: 'image_url', image_url: { url: imageDataUrl } }
              ]
            }
          ]
        })
      });

      if (!resp.ok) {
        lastError = `${model} HTTP ${resp.status}`;
        continue;
      }

      const data = await resp.json();
      const raw = (data?.choices?.[0]?.message?.content || '').trim();
      const cleaned = raw.replace(/```json|```/gi, '').trim();
      const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        lastError = `${model} invalid JSON`;
        continue;
      }

      const parsed = JSON.parse(jsonMatch[0]);
      if (typeof parsed.detected !== 'boolean') {
        lastError = `${model} missing detected flag`;
        continue;
      }

      if (parsed.detected) {
        const sys = parseInt(parsed.sys, 10);
        const dia = parseInt(parsed.dia, 10);
        const pulse = parseInt(parsed.pulse, 10);
        // 強制生理邏輯檢查：合理範圍 ＋ 上壓必須大於下壓（sys > dia）
        if (!(sys >= 60 && sys <= 260 && dia >= 30 && dia <= 180 && sys > dia && pulse >= 30 && pulse <= 220)) {
          return res.status(200).json({
            detected: false,
            reason: '螢幕數字模糊、反光或上壓未大於下壓，請重新對準拍攝',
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
      lastError = err.message;
    }
  }

  return res.status(502).json({ detected: false, reason: `視覺模型暫時繁忙（${lastError}）` });
};
