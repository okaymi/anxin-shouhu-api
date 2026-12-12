module.exports = async function handler(req, res) {
  // 允許 GitHub Pages 及本機 HTML 跨域呼叫
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();

  const MODELS = [
    'nvidia/nemotron-3-ultra-550b-a55b:free',
    'nvidia/nemotron-3.5-super-vl:free',
    'openrouter/free'
  ];

  // 用瀏覽器直接開 /api/chat 可檢查部署與環境變數狀態
  if (req.method === 'GET') {
    return res.status(200).json({
      status: 'ok',
      hasApiKey: Boolean(process.env.OPENROUTER_API_KEY),
      models: MODELS,
      message: '安心守護「談」粵語 Chatbot 後端（NVIDIA 主力＋雙語粵語強化版）正常運作中'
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
    : 'No prior abnormal memories (暫無過往異常記憶)';

  const voiceHint = voiceMeta && voiceMeta.clarityHint
    ? `Voice acoustics hint: ${voiceMeta.clarityHint}`
    : 'Text input';

  // 用英文清晰指令＋廣東話口語詞彙英譯表＋粵語範例，令 NVIDIA 英文強項模型準確聽明廣東話並以地道港式粵語回覆
  const systemPrompt = `You are "安心守護" (Anxin Shouhu), a warm Hong Kong home stroke-prevention AI companion talking to an elderly user (address them as: ${addr}).

[CANTONESE SLANG TO MEDICAL MEANING GLOSSARY]
Understand these Hong Kong Cantonese expressions accurately:
- 黐脷筋 / 講嘢唔清 / 咬字唔清 / 含糊 = slurred speech / difficulty speaking (FAST stroke warning sign)
- 冇力 / 無乜力 / 腳軟 / 舉唔起 / 痹 = unilateral limb weakness or numbness
- 眼矇 / 重影 / 睇唔清 = blurred or double vision
- 企唔穩 / 頭暈 / 暈一暈 / 浮下浮下 = dizziness / loss of balance
- 嘴角歪 / 面僵硬 = facial droop / asymmetry
- 老咗 / 記性差 / 唔夠訓 = elderly user mistakenly blaming stroke symptoms on normal aging or poor sleep
- 飲完早茶 / 訓得幾好 / 精神唔錯 = feeling well, had dim sum / slept well

[AGENT TOOL CONTEXT ALREADY RETRIEVED]
- Risk Level: ${riskLevel} (GREEN = safe; AMBER = early warning, family notified & 1-hour follow-up scheduled; RED = high emergency, family notified & ready for red SOS button)
- Risk Summary: ${reasonSummary}
- 30-Day Memory Bank: ${memText}
- Latest Blood Pressure: ${bpSummary}
- ${voiceHint}

[STRICT OUTPUT RULES]
1. LANGUAGE: Reply ONLY in natural, warm Hong Kong colloquial Cantonese using Traditional Chinese characters (繁體香港廣東話口語).
   - MUST use spoken Cantonese words: 唔好 (not 不要), 而家 (not 現在), 講嘢 (not 說話), 睇醫生 (not 看醫生), 坐低休息 (not 坐下休息), 係 (not 是), 冇 (not 沒有), 千祈 (not 千萬), 嘅 (not 的), 咗 (not 了).
   - NEVER use English words, Simplified Chinese, markdown symbols (* or #), bullet lists, or <think> tags.
2. LENGTH: Keep it between 90 and 140 Chinese characters, flowing smoothly for Cantonese text-to-speech (TTS).
3. RISK-SPECIFIC CONTENT:
   - If GREEN: Respond warmly, note that today's good status is recorded, remind them to drink water and relax.
   - If AMBER: Gently warn NOT to dismiss slurred speech or dizziness as just getting old (「老咗」). Mention you have already notified their family based on their records and scheduled a check-in in 1 hour. Ask gently if they have one-sided limb weakness or double vision.
   - If RED: Stay calm and firm. Tell them to sit down safely immediately, confirm family has been alerted, and remind them to long-press the red SOS button below if they cannot speak.
4. SAFETY BOUNDARY: Never diagnose or guarantee "no stroke". End briefly reminding this is only an auxiliary hint and to seek medical help promptly if unwell.

[TONE EXAMPLES]
- AMBER example: 「${addr}，千祈唔好以為講嘢黐脷筋只係老咗呀！我結合咗你嘅紀錄，已經通知咗家人，亦會喺一小時後再跟進你。你而家先坐低休息，順便話我知有冇單邊手腳冇力或者睇嘢重影？呢度只係輔助提示，唔舒服記得盡快睇醫生。」
- RED example: 「${addr}，你而家嘅情況好重要，請即刻坐低保持安全唔好郁！我已經第一時間通知咗家人，如果講唔出聲或者仲唔舒服，請即刻長按下面粒紅色求救掣搵救兵。呢度只係輔助提示，切記盡快求醫。」`;

  function cleanReplyText(raw) {
    return String(raw || '')
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .replace(/[*#`]/g, '')
      .replace(/^["「]|["」]$/g, '')
      .trim();
  }

  async function callOpenRouter(model, useReasoningConfig) {
    const payload = {
      model,
      temperature: 0.35,
      max_tokens: 2048,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userText }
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
        'X-Title': 'Anxin Shouhu AI Agent'
      },
      body: JSON.stringify(payload)
    });
  }

  let lastError = 'All models failed';

  for (const model of MODELS) {
    try {
      let resp = await callOpenRouter(model, true);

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
