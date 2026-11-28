// Grind 邮箱确认注册服务
// 部署到 Render / Vercel / 任意 Node 环境
// 需要环境变量：SMTP_HOST SMTP_PORT SMTP_USER SMTP_PASS FROM_EMAIL PUBLIC_URL
// 可选：BMob 用下面常量（免费版直接写死也行）

import express from "express";
import cors from "cors";
import nodemailer from "nodemailer";
import crypto from "crypto";

const app = express();
app.use(cors());
app.use(express.json({ limit: "1mb" }));

const PORT = process.env.PORT || 3000;
const PUBLIC_URL = (process.env.PUBLIC_URL || "http://localhost:" + PORT).replace(/\/$/, "");

const BMOB_API = "https://api.codenow.cn";
const BMOB_APP = process.env.BMOB_APP || "89d79d2649eb801ba7aca6141ae4a927";
const BMOB_KEY = process.env.BMOB_KEY || "f01a042d234d9aed6909730fc5f94fec";

const smtp = nodemailer.createTransport({
  host: process.env.SMTP_HOST || "smtp.qq.com",
  port: Number(process.env.SMTP_PORT || 465),
  secure: Number(process.env.SMTP_PORT || 465) === 465,
  auth: {
    user: process.env.SMTP_USER || "",
    pass: process.env.SMTP_PASS || ""
  }
});

const FROM = process.env.FROM_EMAIL || process.env.SMTP_USER || "";

async function bmob(method, path, body) {
  const res = await fetch(BMOB_API + path, {
    method,
    headers: {
      "X-Bmob-Application-Id": BMOB_APP,
      "X-Bmob-REST-API-Key": BMOB_KEY,
      "Content-Type": "application/json"
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
  if (!res.ok) throw new Error("Bmob " + res.status + " " + text);
  if (json && json.error) throw new Error("Bmob " + json.error);
  return json;
}

function clientIp(req) {
  const xf = req.headers["x-forwarded-for"];
  if (xf) return String(xf).split(",")[0].trim();
  return req.socket?.remoteAddress || "unknown";
}

function esc(s) {
  return String(s || "").replace(/[<>&"]/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));
}

// 注册：先存待确认记录，再发确认邮件
app.post("/register", async (req, res) => {
  try {
    const { email, password, device, deviceId } = req.body || {};
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return res.status(400).json({ ok: false, error: "邮箱格式不对" });
    }
    if (!password || password.length < 6) {
      return res.status(400).json({ ok: false, error: "密码至少 6 位" });
    }
    const ip = clientIp(req);
    const token = crypto.randomBytes(24).toString("hex");

    // 同一个邮箱重复注册：删掉旧的待确认
    const where = encodeURIComponent(JSON.stringify({ email }));
    const dup = await bmob("GET", "/1/classes/PendingUser?where=" + where + "&limit=20");
    for (const r of dup.results || []) {
      await bmob("DELETE", "/1/classes/PendingUser/" + r.objectId);
    }

    await bmob("POST", "/1/classes/PendingUser", {
      email,
      password,
      token,
      device: device || "",
      deviceId: deviceId || "",
      ip
    });

    const link = PUBLIC_URL + "/confirm?token=" + token;
    const html = `
      <div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:520px;margin:0 auto;padding:28px">
        <h2 style="color:#0f172a">🔥 确认注册 Grind</h2>
        <p style="color:#475569;line-height:1.7">你正在注册 Grind，点击下面的按钮完成确认。链接 24 小时内有效。</p>
        <p style="margin:28px 0">
          <a href="${link}" style="background:#2BB8A6;color:#fff;text-decoration:none;padding:14px 26px;border-radius:12px;font-weight:600;display:inline-block">
            确认注册
          </a>
        </p>
        <p style="color:#94a3b8;font-size:12px">如果不是你本人操作，忽略这封邮件即可。</p>
        <p style="color:#cbd5e1;font-size:11px;word-break:break-all">打不开按钮？复制这个链接：<br>${link}</p>
      </div>`;

    await smtp.sendMail({
      from: FROM,
      to: email,
      subject: "确认注册 Grind",
      html
    });

    res.json({ ok: true, message: "确认邮件已发送，请去邮箱点确认" });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// 点邮件里的链接
app.get("/confirm", async (req, res) => {
  const token = req.query.token;
  if (!token) return res.status(400).send("缺少 token");
  try {
    const where = encodeURIComponent(JSON.stringify({ token }));
    const found = await bmob("GET", "/1/classes/PendingUser?where=" + where + "&limit=1");
    const rec = (found.results || [])[0];
    if (!rec) return res.status(400).send("链接无效或已使用");

    try {
      await bmob("POST", "/1/users", {
        username: rec.email,
        password: rec.password,
        email: rec.email
      });
    } catch (e) {
      // 已存在就当作成功
      if (!String(e.message).includes("already") && !String(e.message).includes("exist")) {
        console.error(e);
      }
    }

    await bmob("POST", "/1/classes/LoginLog", {
      type: "register-confirm",
      account: rec.email,
      device: rec.device || "",
      deviceId: rec.deviceId || "",
      ip: rec.ip || "",
      ts: new Date().toISOString()
    });

    await bmob("DELETE", "/1/classes/PendingUser/" + rec.objectId);

    res.send(`<html><body style="font-family:sans-serif;text-align:center;padding:60px 20px;background:#f8fafc">
      <h1 style="color:#0f172a">✅ 注册成功</h1>
      <p style="color:#475569">现在回到 Grind App，用这个邮箱和密码登录即可。</p>
    </body></html>`);
  } catch (e) {
    console.error(e);
    res.status(500).send("确认失败：" + e.message);
  }
});

app.get("/", (req, res) => res.send("Grind auth server is running"));

app.listen(PORT, () => console.log("Grind auth server on " + PORT));
