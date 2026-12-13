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
      message: '安心守護「談」粵語 Chatbot 後端（NVIDIA 主力＋粵語同音醫療詞防錯安全版）正常運作中'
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

  // 伺服器端第二層防線：粵語 ASR 同音醫療詞糾錯表（就算舊版前端傳來錯字亦能修正）
  const ASR_RULES = [
    [/鬱唔到|鬱唔倒|郁唔倒|玉唔到|育唔到|欲唔到|郁唔度|鬱唔度|喐唔到|郁吾到|鬱吾到/g, '郁唔到'],
    [/唔鬱得|唔玉得|唔喐得|唔郁到|唔鬱到/g, '唔郁得'],
    [/全身鬱|傳身郁|傳身鬱|全心郁|全心鬱/g, '全身郁'],
    [/七里干|七里乾|痴利根|癡利根|黐利根|吃力筋|吃利根|癡脷筋|痴脷筋|黐利筋|遲利根|痴痢筋|癡痢筋|黐痢筋|吃力根|七里筋|痴利筋/g, '黐脷筋'],
    [/幾唔穩|企唔允|企唔聞|企吾穩|企唔隱|企唔雲|企唔門|起唔穩/g, '企唔穩'],
    [/蟲影|忠影|從影|沖影|仲影/g, '重影'],
    [/睇(?:嘢|野|到)?重型/g, '睇嘢重影'],
    [/講野唔清|講嘢唔輕|講嘢吾清|講野吾清/g, '講嘢唔清'],
    [/講唔出星|講吾出聲|講唔到野|講唔到嘢|講吾到嘢|講唔出野|講唔出嘢/g, '講唔出聲'],
    [/冇乜歷|無乜歷|某乜力|冇晒歷|冇哂力/g, '冇力'],
    [/麻閉|麻幣|嗎痹|馬痹|麻卑|麻脾/g, '麻痺'],
    [/眼蒙|眼夢|眼懵/g, '眼矇'],
    [/頭運|頭雲|投暈|頭渾|頭溫/g, '頭暈'],
    [/透唔到器|抖唔到氣|抖唔到器|唞唔到氣/g, '透唔到氣'],
    [/起吾到身|起唔倒身/g, '起唔到身']
  ];

  let normalizedText = String(userText || '');
  const appliedFixes = [];
  for (const [re, to] of ASR_RULES) {
    normalizedText = normalizedText.replace(re, (m) => {
      if (m !== to) appliedFixes.push(`${m}->${to}`);
      return to;
    });
  }

  // 伺服器端危急安全覆蓋：如聽到「全身郁唔到／郁唔到／癱咗／講唔出聲／透唔到氣／救命」等，強制升格為 RED，絕不會當成 GREEN 講「好開心」
  const serverImmobileRed = /全身郁唔到|郁唔到|唔郁得|癱咗|癱瘓|起唔到身|講唔出聲|失語|透唔到氣|休克|昏迷|暈低|救命|心口痛|胸痛/.test(normalizedText);
  const serverDistressAmber = /黐脷筋|口齒|講嘢唔清|冇力|無力|麻痺|重影|眼矇|企唔穩|頭暈|頭痛|嘴角歪|面歪|唔舒服|好辛苦|好痛|作嘔|冒冷汗/.test(normalizedText);
  let effectiveRisk = riskLevel;
  if (serverImmobileRed) {
    effectiveRisk = 'RED';
  } else if (effectiveRisk === 'GREEN' && serverDistressAmber) {
    effectiveRisk = 'AMBER';
  }

  const memText = Array.isArray(memories) && memories.length
    ? memories.map(m => `[${m.date || ''}] ${m.tag || ''}：${m.text || ''}`).join('；')
    : 'No prior abnormal memories (暫無過往異常記憶)';

  const voiceHint = voiceMeta && voiceMeta.clarityHint
    ? `Voice acoustics hint: ${voiceMeta.clarityHint}`
    : 'Text input';

  // 用英文清晰指令＋廣東話口語及 ASR 同音錯字詞彙表＋嚴格安全邊界，令 NVIDIA 穩定聽明廣東話並以地道繁體粵語回覆
  const systemPrompt = `You are "安心守護" (Anxin Shouhu), a warm Hong Kong home stroke-prevention AI companion talking to an elderly user (address them as: ${addr}).
IMPORTANT: User messages may come from Hong Kong Cantonese speech-to-text (ASR) and can contain homophone typos. Always interpret homophones medically in Cantonese context.

[CANTONESE SLANG & ASR HOMOPHONE MEDICAL GLOSSARY]
- 郁唔到 / 鬱唔到 / 喐唔到 / 動唔到 / 唔郁得 / 全身郁唔到 / 癱咗 / 起唔到身 = CANNOT MOVE / PARALYSIS (CRITICAL RED MEDICAL EMERGENCY!)
- 黐脷筋 / 七里干 / 痴利根 / 講嘢唔清 / 咬字唔清 / 含糊 = slurred speech / difficulty speaking (FAST stroke warning sign)
- 講唔出聲 / 講唔到嘢 / 失語 = unable to speak / aphasia (CRITICAL RED EMERGENCY!)
- 冇力 / 無乜力 / 腳軟 / 舉唔起 / 麻痺 / 痹 = unilateral limb weakness or numbness
- 眼矇 / 重影 / 蟲影 / 睇唔清 = blurred or double vision
- 企唔穩 / 幾唔穩 / 頭暈 / 暈一暈 = dizziness / loss of balance
- 嘴角歪 / 面僵硬 = facial droop / asymmetry
- 透唔到氣 / 心口痛 / 胸痛 / 救命 = shortness of breath / chest pain / emergency help needed
- 老咗 / 記性差 / 唔夠訓 = elderly user mistakenly blaming stroke symptoms on normal aging

[AGENT TOOL CONTEXT ALREADY RETRIEVED]
- Effective Risk Level: ${effectiveRisk} (GREEN = safe; AMBER = early warning, family notified & 1-hour follow-up scheduled; RED = CRITICAL EMERGENCY, family notified & ready for red SOS button)
- Risk Summary: ${reasonSummary}
- ASR Auto-Corrections Applied: ${appliedFixes.length ? appliedFixes.join(', ') : 'none'}
- 30-Day Memory Bank: ${memText}
- Latest Blood Pressure: ${bpSummary}
- ${voiceHint}

[STRICT SAFETY & OUTPUT RULES]
1. CRITICAL SAFETY OVERRIDE: NEVER express happiness or relief (NEVER say 好開心 / 好安心 / 精神唔錯) if the user mentions ANY inability to move (郁唔到/鬱唔到), weakness, numbness, dizziness, pain, slurred speech, or discomfort!
2. LANGUAGE: Reply ONLY in natural, warm Hong Kong colloquial Cantonese using Traditional Chinese characters (繁體香港廣東話口語).
   - MUST use spoken Cantonese words: 唔好, 而家, 講嘢, 睇醫生, 坐低休息, 係, 冇, 千祈, 嘅, 咗.
   - NEVER use English words, Simplified Chinese, markdown symbols (* or #), bullet lists, or <think> tags.
3. LENGTH: Keep it between 90 and 140 Chinese characters, flowing smoothly for Cantonese text-to-speech (TTS).
4. RISK-SPECIFIC CONTENT:
   - If RED (including 郁唔到 / paralysis / severe FAST signs): Stay calm and urgent. Tell them NOT to force movement, stay safe right where they are, confirm family has been alerted immediately, and urge them to long-press the red SOS button below (or get nearby help to call 999) right away.
   - If AMBER: Gently warn NOT to dismiss slurred speech or dizziness as just getting old (「老咗」). Mention you have already notified their family and scheduled a 1-hour follow-up. Ask gently if they have limb weakness or double vision.
   - If GREEN (ONLY when user is genuinely feeling well): Respond warmly, note today's good status is recorded, remind them to drink water and relax.
5. MEDICAL BOUNDARY: Never diagnose or guarantee "no stroke". End briefly reminding this is an auxiliary hint and to seek medical help promptly if unwell.`;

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
      temperature: 0.3,
      max_tokens: 2048,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: normalizedText }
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
          modelUsed: data.model || model,
          effectiveRisk,
          normalizedText,
          appliedFixes
        });
      }

      lastError = `${model} empty content`;
    } catch (err) {
      lastError = `${model} ${err.message}`;
    }
  }

  return res.status(502).json({ error: lastError });
};
