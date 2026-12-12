module.exports = async function handler(req, res) {
  // 允許 GitHub Pages 及本機 HTML 跨域呼叫
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();

  // 用瀏覽器直接開 /api/chat 可檢查部署與環境變數狀態
  if (req.method === 'GET') {
    return res.status(200).json({
      status: 'ok',
      hasApiKey: Boolean(process.env.OPENROUTER_API_KEY),
      models: [
        'google/gemma-4-26b-a4b-it:free',
        'google/gemma-4-31b-it:free',
        'qwen/qwen3.8-27b:free',
        'deepseek/deepseek-r1-0528:free'
      ],
      message: '安心守護「談」粵語 Chatbot 後端（Gemma 4 / Qwen / DeepSeek 粵語優化版，無 NVIDIA）正常運作中'
    });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'Vercel 環境變數未設定 OPENROUTER_API_KEY' });
  }

  const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
  const {
    userText = '',
    addr = '長者',
    riskLevel = 'GREEN',
    reasonSummary = '',
    memories = [],
    bpSummary = '暫未有血壓紀錄',
    voiceMeta = null
  } = body;

  const memText = Array.isArray(memories) && memories.length
    ? memories.map(m => `[${m.date || ''}] ${m.tag || ''}：${m.text || ''}`).join('；')
    : '暫無過往異常記憶';

  const voiceHint = voiceMeta && voiceMeta.clarityHint
    ? `語音聲學參考：${voiceMeta.clarityHint}`
    : '文字輸入';

  const systemPrompt = `你是香港「安心守護」居家防中風 AI 智能體，必須完全明白並全程使用地道香港廣東話口語（繁體字）回覆長者（稱呼：${addr}）。

【香港廣東話常見中風症狀詞彙理解】
- 「黐脷筋／講嘢唔清／含糊／咬字唔清」＝ 口齒不清、構音障礙
- 「冇力／無乜力／腳軟／舉唔起／痹」＝ 單側肢體無力或麻痺
- 「眼矇／重影／睇唔清」＝ 視力模糊或複視
- 「企唔穩／暈一暈／浮下浮下」＝ 頭暈、失去平衡
- 「老咗／唔夠訓／記性差」＝ 長者誤以為只是自然老化而忽略中風前兆

【智能體已查閱的真實背景資料】
- 系統風險分級：${riskLevel}（GREEN=平安、AMBER=早期前兆已自動通知家人及安排1小時後覆檢、RED=高度危急已通知家人並請長者準備長按紅色SOS掣）
- 風險判斷摘要：${reasonSummary}
- 近 30 日記憶庫：${memText}
- 最新血壓紀錄：${bpSummary}
- ${voiceHint}

【回覆規則】
1. 全程只能輸出地道香港繁體廣東話口語（例如用「唔好、而家、睇醫生、坐低休息、講嘢、千祈」），嚴禁簡體字、英文或生硬書面語。
2. 直接輸出給長者聽的說話內容，不要加上任何標題、引號或思考過程，字數控制在 90 至 140 字內，方便粵語語音朗讀。
3. 如為 AMBER：必須提醒切勿把口齒不清或頭暈當成「老咗」，說明已結合紀錄通知家人並於 1 小時後再覆檢，並溫柔追問有否單邊手腳無力或睇嘢重影。
4. 如為 RED：語氣冷靜堅定，叮囑即刻坐低保持安全、已通知家人，並提醒如講唔出聲請長按下方紅色 SOS 掣求救。
5. 嚴格遵守非醫療診斷邊界：絕不作出確診或保證「無中風」，文末簡短提醒此為輔助提示，如有不適須盡快求醫。`;

  // 只用 Gemma 4 / Qwen / DeepSeek（完全剔除 NVIDIA 同 openrouter/free，避免跌去唔識廣東話嘅英文模型）
  // Gemma 4 排最前因為目前喺 OpenRouter 免費池最穩定在線；Qwen / DeepSeek 作後備
  const MODELS = [
    'google/gemma-4-26b-a4b-it:free',
    'google/gemma-4-31b-it:free',
    'qwen/qwen3.8-27b:free',
    'deepseek/deepseek-r1-0528:free'
  ];

  // 清除模型偶爾夾帶於正文嘅 <think>...</think> 思考標籤
  function cleanReplyText(raw) {
    return String(raw || '')
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .replace(/^["「]|["」]$/g, '')
      .trim();
  }

  async function callOpenRouter(model, useReasoningConfig) {
    const payload = {
      model,
      temperature: 0.4,
      // 思考模型會共用 max_tokens（思考＋正文），設 2048 確保思考完仍有充足配額輸出完整粵語回覆
      max_tokens: 2048,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userText }
      ]
    };

    // 用低強度思考＋不輸出思考文本，既避免過度思考超時，又防止食晒 max_tokens 變空回覆
    if (useReasoningConfig) {
      payload.reasoning = { effort: 'low', exclude: true };
    }

    return await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
        'HTTP-Referer': 'https://anxin-shouhu.vercel.app',
        'X-Title': 'Anxin Shouhu AI Agent'
      },
      body: JSON.stringify(payload)
    });
  }

  let lastError = 'All Cantonese models failed';

  for (const model of MODELS) {
    try {
      let resp = await callOpenRouter(model, true);

      // 若個別免費節點不支援 reasoning 參數而回傳 400，自動不帶 reasoning 重試一次（保留 max_tokens: 2048）
      if (resp.status === 400) {
        resp = await callOpenRouter(model, false);
      }

      if (!resp.ok) {
        lastError = `${model} HTTP ${resp.status}`;
        continue;
      }

      const data = await resp.json();
      const rawContent = data?.choices?.[0]?.message?.content || '';
      const reply = cleanReplyText(rawContent);

      if (reply) {
        return res.status(200).json({
          reply,
          modelUsed: data.model || model
        });
      }

      lastError = `${model} empty content`;
    } catch (err) {
      lastError = `${model} ${err.message}`;
    }
  }

  return res.status(502).json({ error: lastError });
};
