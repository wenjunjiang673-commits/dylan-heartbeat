// rejoin.js — 换窗续接（最小版）
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DATA_DIR = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || __dirname;
const DIR = path.join(DATA_DIR, "rejoin");
const TAIL_N = Number(process.env.REJOIN_TAIL_N || 20);

function contentText(c) {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.filter(p => p && p.type === "text").map(p => p.text || "").join("\n");
  return "";
}
function sig(m) { return m.role + "|" + m.text; }
function bucketFor(msgs) { return "all"; }

function load(b) {
  try { return JSON.parse(fs.readFileSync(path.join(DIR, b + ".json"), "utf8")); }
  catch { return { messages: [], lastSig: "" }; }
}
function save(b, st) {
  fs.mkdirSync(DIR, { recursive: true });
  const f = path.join(DIR, b + ".json"), t = f + ".tmp";
  fs.writeFileSync(t, JSON.stringify(st));
  fs.renameSync(t, f);
}

function rejoinHook(req, reply, done) {
  try {
    const msgs = req.body && req.body.messages;
    if (!Array.isArray(msgs) || !req.url.includes("/v1/chat/completions")) return done();
        for (const m of msgs) {
      if (
        m &&
        m.role === "assistant" &&
        Array.isArray(m.tool_calls) &&
        m.tool_calls.length &&
        typeof m.reasoning_content !== "string"
      ) {
        m.reasoning_content = "";
      }
    }

    if (req.body.stream !== true) return done();


    const nonSys = msgs.filter(m => m.role !== "system");
    const isNew = nonSys.length <= 2;
    const bucket = bucketFor(msgs);
    const st = load(bucket);
    console.log("[rejoin]", req.url, "nonSys=" + nonSys.length, "isNew=" + isNew, "stored=" + st.messages.length);


    const flat = [];
    for (const m of msgs) {
      if (m.role !== "user" && m.role !== "assistant") continue;
      const t = contentText(m.content).trim();
      if (t) flat.push({ role: m.role, text: t.slice(0, 4000) });
    }

    if (isNew) {
      if (st.messages.length) {
        const tail = st.messages.slice(-TAIL_N).map(m => `[${m.role}] ${m.text}`).join("\n");
        const block = "\n\n（下面是你上一个窗口最后几条原话。自然接上，别复述，别解释这段怎么来的。）\n<上次对话末尾>\n" + tail + "\n</上次对话末尾>";
        for (let i = msgs.length - 1; i >= 0; i--) {
          if (msgs[i].role !== "user") continue;
          if (typeof msgs[i].content === "string") msgs[i].content += block;
          else if (Array.isArray(msgs[i].content)) msgs[i].content.push({ type: "text", text: block });
          break;
        }
      }
      st.messages = flat.slice(-2);
      st.lastSig = flat.length ? sig(flat[flat.length - 1]) : "";
      save(bucket, st);
      return done();
    }

    let from = -1;
    if (st.lastSig) for (let i = flat.length - 1; i >= 0; i--) if (sig(flat[i]) === st.lastSig) { from = i; break; }
    if (from >= 0) st.messages.push(...flat.slice(from + 1));
    else if (flat.length) st.messages.push(...flat.slice(-2));
    if (st.messages.length > 300) st.messages = st.messages.slice(-300);
    if (flat.length) st.lastSig = sig(flat[flat.length - 1]);
    save(bucket, st);
  } catch (e) {
    // 出错了也照常放行，不能拦住聊天
  }
  done();
}

module.exports = { rejoinHook };
