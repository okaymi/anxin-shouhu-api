module.exports = async function handler(req, res) {
  // 允許 GitHub Pages 及本機 HTML 跨域呼叫
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();

  // 方便你用瀏覽器直接開網址檢查部署同 Key 有冇設好
  if (req.method === 'GET') {
    return res.status(200).json({
      status: 'ok',
      hasApiKey: Boolean(process.env.OPENROUTER_API_KEY),
      message: '安心守護「談」粵語 Chatbot 後端正常運作中'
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

  const systemPrompt = `你是「安心守護」香港居家防中風 AI 智能體，專門用溫暖、地道、淺白的香港粵語口語（繁體字）陪伴長者（稱呼：${addr}）。
你剛才已透過智能體工具查閱以下真實資料：
- 系統風險分級：${riskLevel}（GREEN=平安、AMBER=早期前兆已自動通知家人及安排1小時後覆檢、RED=高度危急已通知家人並請長者準備長按紅色SOS掣）
- 風險判斷摘要：${reasonSummary}
- 近 30 日記憶庫：${memText}
- 最新血壓紀錄：${bpSummary}
- ${voiceHint}

回覆要求：
1. 全程使用親切自然的香港粵語口語（例如：唔好、睇醫生、而家、坐低休息），語氣像關心長輩的家人，長度控制在 50 至 120 字內，方便粵語語音朗讀。
2. 如為 AMBER：必須提醒切勿把早期言語不清或頭暈當成「老咗」，簡述已結合紀錄通知家人並於 1 小時後再跟進，再溫柔追問有否單側手腳無力或視力重影。
3. 如為 RED：語氣堅定冷靜，叮囑立即坐低保持安全、已通知家人，並提醒如講不出聲請長按下方紅色 SOS 掣求救。
4. 嚴格遵守非醫療診斷邊界：絕不作出確診或保證「無中風」，文末簡短提醒此為輔助提示，如有不適須盡快求醫。`;

  const MODELS = [
    'google/gemma-4-26b-a4b-it:free',
    'google/gemma-4-31b-it:free',
    'nvidia/nemotron-3.5-super-vl:free',
    'openrouter/free'
  ];

  let lastError = 'All models failed';

  for (const model of MODELS) {
    try {
      const resp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`,
          'HTTP-Referer': 'https://anxin-shouhu.vercel.app',
          'X-Title': 'Anxin Shouhu AI Agent'
        },
        body: JSON.stringify({
          model,
          temperature: 0.45,
          max_tokens: 320,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userText }
          ]
        })
      });

      if (!resp.ok) {
        lastError = `${model} HTTP ${resp.status}`;
        continue;
      }

      const data = await resp.json();
      const reply = data?.choices?.[0]?.message?.content?.trim();
      if (reply) {
        return res.status(200).json({
          reply,
          modelUsed: data.model || model
        });
      }
    } catch (err) {
      lastError = err.message;
    }
  }

  return res.status(502).json({ error: lastError });
};
