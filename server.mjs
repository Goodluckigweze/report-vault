import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { SEEDED, dedup, injectionCheck, searchHistory, extract, cleanOcrText, receiptText, askAnswer, nextAction, yearRecap, comparisonProof, understand, vaultSummary, smartTags, fieldConfidence, versionDiff, reminderIcs, vaultCsv, filterHistory } from "./core.mjs";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8080);
const MAX_BODY = 32 * 1024;
const MAX_UPLOAD = 5 * 1024 * 1024;
const FILES_DIR = process.env.FILES_DIR || path.join(DIR, "files");
fs.mkdirSync(FILES_DIR, { recursive: true });
const HISTORY_FILE = process.env.HISTORY_FILE || path.join(DIR, "history.json");
const STATIC = { "/": ["index.html", "text/html; charset=utf-8"], "/index.html": ["index.html", "text/html; charset=utf-8"], "/core.mjs": ["core.mjs", "text/javascript; charset=utf-8"] };

export function safeName(title, fingerprint) {
  const clean = String(title || "document").replace(/[^A-Za-z0-9 _-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "document";
  return `${fingerprint.slice(0, 12)}-${clean}.txt`;
}
export function safeFileName(title, fingerprint, ext) {
  const clean = String(title || "document").replace(/\.[A-Za-z0-9]+$/, "").replace(/[^A-Za-z0-9 _-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "document";
  return `${String(fingerprint).slice(0, 12)}-${clean}.${ext}`;
}
const UPLOAD_TYPES = { pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", txt: "text/plain; charset=utf-8" };
export function validateUpload(filename, buf) {
  const ext = String(filename || "").split(".").pop().toLowerCase();
  if (!UPLOAD_TYPES[ext]) return { ok: false, error: "Only PDF, PNG, JPG or TXT originals, up to 5 MB." };
  if (!buf || !buf.length) return { ok: false, error: "Empty file." };
  if (buf.length > MAX_UPLOAD) return { ok: false, error: "File too large. Originals up to 5 MB in this demo." };
  const magicOk =
    ext === "pdf" ? buf.subarray(0, 5).toString("latin1") === "%PDF-" :
    ext === "png" ? buf.length > 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 :
    (ext === "jpg" || ext === "jpeg") ? buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff :
    !buf.includes(0);
  if (!magicOk) return { ok: false, error: "File content does not match its type. Upload rejected." };
  return { ok: true, ext: ext === "jpeg" ? "jpg" : ext, mime: UPLOAD_TYPES[ext] };
}
export function extractUploadText(ext, buf, filename) {
  if (ext === "txt") return { text: buf.toString("utf8"), note: "Text extracted from original." };
  if (ext === "pdf") {
    const raw = buf.toString("latin1");
    const parts = [];
    for (const m of raw.matchAll(/\((?:\\.|[^\\()])*\)\s*Tj/g)) parts.push(m[0].replace(/\s*Tj$/, "").slice(1, -1).replace(/\\([()\\])/g, "$1"));
    for (const m of raw.matchAll(/\[((?:\((?:\\.|[^\\()])*\)[^\]]*)+)\]\s*TJ/g)) {
      for (const t of m[1].matchAll(/\((?:\\.|[^\\()])*\)/g)) parts.push(t[0].slice(1, -1).replace(/\\([()\\])/g, "$1"));
    }
    const text = parts.join(" ").replace(/\s+/g, " ").trim();
    if (text.length >= 12) return { text, note: "Text layer extracted with plain code. No OCR claimed." };
    return { text: "", note: "PDF metadata only. No readable text layer found, no OCR claimed. Exact original stored." };
  }
  return { text: "", note: "Image metadata only. No OCR claimed. Exact original stored." };
}

function runTool(cmd,args,input,timeout=30000){
 return new Promise((resolve,reject)=>{
  const child=execFile(cmd,args,{timeout,maxBuffer:8*1024*1024,encoding:"buffer"},(err,stdout)=>err?reject(err):resolve(stdout));
  child.stdin.on("error",()=>{});
  if(input)child.stdin.end(input);else child.stdin.end();
 });
}
export const OCR_PREPROCESS_ARGS=["-","-auto-orient","-resize","200%","-colorspace","Gray","-normalize","-contrast-stretch","1%x1%","-sharpen","0x1","-deskew","40%","png:-"];
export const OCR_STRONG_ARGS=["-","-auto-orient","-resize","300%","-colorspace","Gray","-normalize","-level","20%,85%","-threshold","62%","-sharpen","0x1.5","-deskew","40%","png:-"];
export const OCR_TRIES=["raw psm6","preprocessed psm6","preprocessed psm4","preprocessed psm11","strong contrast psm6","raw psm11","raw psm4"];
export async function preprocessImage(buf,args=OCR_PREPROCESS_ARGS){
 for(const cmd of ["magick","convert"]){
  try{const out=await runTool(cmd,args,buf,30000); if(out&&out.length>100)return out;}catch{}
 }
 return null;
}
export function ocrScore(text){
 const s=cleanOcrText(text||""); if(!s.trim())return 0;
 const m=extract(s);
 const words=s.split(/\s+/).filter(Boolean);
 const good=words.filter(w=>/^[A-Za-z][A-Za-z'&.-]*$/.test(w)||/^[$£€]?\d[\d,.]*$/.test(w)).length;
 const garbage=words.length?1-good/words.length:1;
 let score=Math.min(35,words.length*1.2);
 if(m.type!=="document")score+=15;
 if(m.amount)score+=18;
 if(m.date)score+=12;
 if(m.person)score+=10;
 if(m.due)score+=10;
 score-=garbage*30;
 return Math.max(0,Math.min(100,Math.round(score)));
}
async function tesseract(buf,psm){
 const out=await runTool("tesseract",["stdin","stdout","--psm",String(psm),"-l","eng"],buf,30000);
 return cleanOcrText(out.toString("utf8")).replace(/[ \t]+\n/g,"\n").trim();
}
export async function ocrImage(buf){
 const attempts=[];
 const tries=[["raw psm6",buf,6]];
 const pre=await preprocessImage(buf);
 if(pre){tries.push(["preprocessed psm6",pre,6],["preprocessed psm4",pre,4],["preprocessed psm11",pre,11]);}
 const strong=await preprocessImage(buf,OCR_STRONG_ARGS);
 if(strong)tries.push(["strong contrast psm6",strong,6]);
 tries.push(["raw psm11",buf,11],["raw psm4",buf,4]);
 let best={text:"",quality:0,method:"none"};
 for(const [method,input,psm] of tries){
  try{
   const text=await tesseract(input,psm);
   const quality=ocrScore(text);
   attempts.push({method,quality,chars:text.length});
   if(quality>best.quality||(quality===best.quality&&text.length>best.text.length))best={text,quality,method};
   if(best.quality>=92)break;
  }catch{attempts.push({method,quality:0,chars:0,error:true});}
 }
 return {...best,attempts,preprocessed:!!pre};
}
export async function ocrPdf(buf){
 const dir=fs.mkdtempSync(path.join(FILES_DIR,".ocr-"));
 try{
  const pdf=path.join(dir,"in.pdf");fs.writeFileSync(pdf,buf);
  await runTool("pdftoppm",["-png","-r","300","-f","1","-l","3",pdf,path.join(dir,"page")],null,45000);
  const pages=fs.readdirSync(dir).filter(f=>f.endsWith(".png")).sort().slice(0,3);
  const parts=[];let quality=0;const attempts=[];
  for(const page of pages){const r=await ocrImage(fs.readFileSync(path.join(dir,page)));parts.push(r.text);quality=Math.max(quality,r.quality);attempts.push(...r.attempts);}
  return {text:parts.join("\n").trim(),quality,method:"pdf 300dpi preprocessed",attempts,preprocessed:true};
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
}
export async function extractUploadTextOcr(ext,buf,filename){
 const base=extractUploadText(ext,buf,filename);
 if(base.text)return {...base,ocr:false,ocrQuality:null};
 try{
  const r=ext==="pdf"?await ocrPdf(buf):(ext==="png"||ext==="jpg")?await ocrImage(buf):{text:"",quality:0,method:"none",attempts:[]};
  const guidance=r.quality>=70?"Scan read clearly.":r.quality>=40?"Scan readable. Check low confidence fields, retake sharper and straight if a field looks wrong.":"Scan weak. Retake flat, straight, well lit, fill the frame, avoid glare.";
  if(r.text.length>=12)return {text:r.text,note:`OCR read the scanned original on the Sprite (${r.method}, quality ${r.quality}/100). ${guidance} Exact original stored.`,ocr:true,ocrQuality:r.quality,ocrMethod:r.method,ocrAttempts:r.attempts};
  return {...base,note:`OCR found no readable text (quality ${r.quality}/100). ${guidance} Exact original stored.`,ocr:true,ocrQuality:r.quality,ocrMethod:r.method,ocrAttempts:r.attempts};
 }catch{
  return {...base,note:"OCR tool unavailable on this host. Exact original stored, metadata only.",ocr:false,ocrQuality:null};
 }
}
export function byteHash(buf) { return crypto.createHash("sha256").update(buf).digest("hex"); }
export function strongFingerprint(text) {
  return crypto.createHash("sha256").update(String(text).trim().toLowerCase().replace(/\s+/g, " ")).digest("hex");
}
function loadHistory() {
  try {
    const saved = JSON.parse(fs.readFileSync(HISTORY_FILE, "utf8"));
    if (Array.isArray(saved) && saved.length) {
      const seededIds = new Set(SEEDED.map(h => h.id));
      const live = saved.filter(h => !seededIds.has(h.id));
      return [...live, ...SEEDED.map(h => ({ ...h, strong: strongFingerprint(h.text) }))].sort((a,b)=>String(b.filed).localeCompare(String(a.filed)) || b.id-a.id);
    }
  } catch {}
  return SEEDED.map(h => ({ ...h, strong: strongFingerprint(h.text) }));
}
let history = loadHistory();
function persist() {
  const tmp = HISTORY_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(history, null, 1));
  fs.renameSync(tmp, HISTORY_FILE);
}

export const DEMO_PIN="2026";
export const QUOTA_BYTES=100*1024*1024;
export function entrySize(h){return Number(h.size||Buffer.byteLength(h.text||"","utf8")||0)}
export function storageInfo(list,quota=QUOTA_BYTES){
 const used=list.reduce((n,h)=>n+entrySize(h),0);
 return {usedBytes:used,usedMB:Math.round(used/1048576*100)/100,quotaBytes:quota,quotaMB:Math.round(quota/1048576),percent:Math.min(100,Math.round(used/quota*1000)/10),entries:list.length,boxFiles:list.filter(h=>h.boxFileId).length,nearQuota:used>quota*0.8,warning:used>quota*0.8?"Storage near your vault quota. Delete private entries you no longer need.":null};
}
const LOCK_FILE=process.env.LOCK_FILE||path.join(DIR,"vault-lock.json");
const VAULTS_FILE=process.env.VAULTS_FILE||path.join(DIR,"vaults.json");
const CORRECTIONS_FILE=process.env.CORRECTIONS_FILE||path.join(DIR,"corrections.json");
const RECYCLE_FILE=process.env.RECYCLE_FILE||path.join(DIR,"recycle-queue.json");
export const USER_QUOTA_BYTES=25*1024*1024;
export function hashPin(pin,salt){return crypto.scryptSync(String(pin),salt,64).toString("hex")}
export function pinValid(pin){return /^\d{4,8}$/.test(String(pin||""))}
export function emailValid(email){return !email||(/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(String(email).trim())&&String(email).length<=120)}
export function normalizeEmail(email){return String(email||"").trim().toLowerCase().slice(0,120)||null}
export function maskEmail(email){if(!email)return null;const [a,b]=String(email).split("@");return (a?a[0]+"***":"***")+"@"+(b||"")}
const RECOVERY_ALPHABET="ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function generateRecoveryCode(){
 const bytes=crypto.randomBytes(12);let raw="";
 for(const b of bytes)raw+=RECOVERY_ALPHABET[b%RECOVERY_ALPHABET.length];
 return "RV-"+raw.slice(0,4)+"-"+raw.slice(4,8)+"-"+raw.slice(8,12);
}
export function normalizeRecoveryCode(code){return String(code||"").toUpperCase().replace(/[^A-Z0-9]/g,"")}
export function recoveryCodeValid(code){return /^RV[A-HJ-NP-Z2-9]{12}$/.test(normalizeRecoveryCode(code))}
export function hashRecoveryCode(code,salt){return crypto.scryptSync(normalizeRecoveryCode(code),salt,64).toString("hex")}
function setRecoveryCode(vault){
 const code=generateRecoveryCode();
 vault.recoverySalt=crypto.randomBytes(16).toString("hex");
 vault.recoveryHash=hashRecoveryCode(code,vault.recoverySalt);
 vault.recoveryCreated=new Date().toISOString();
 return code;
}
function checkRecoveryCode(vault,code){
 // Dummy hash keeps missing vault and wrong code on the same generic path.
 const salt=vault?.recoverySalt||"report-vault-dummy-salt";
 const expected=vault?.recoveryHash||hashRecoveryCode("RV-AAAA-AAAA-AAAA",salt);
 const a=Buffer.from(hashRecoveryCode(code||"",salt),"hex"),b=Buffer.from(expected,"hex");
 return !!vault&&!!vault.recoveryHash&&recoveryCodeValid(code)&&a.length===b.length&&crypto.timingSafeEqual(a,b);
}
export function sanitizeVaultName(name){
 const clean=String(name||"").replace(/[^A-Za-z0-9 _'-]/g," ").replace(/\s+/g," ").trim().slice(0,40);
 return clean.length>=2?clean:null;
}
export function vaultKey(name){return String(name||"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim()}
function writeJson600(file,data){const tmp=file+".tmp";fs.writeFileSync(tmp,JSON.stringify(data,null,1),{mode:0o600});fs.renameSync(tmp,file)}
function demoVault(){
 let salt,hash;
 try{const d=JSON.parse(fs.readFileSync(LOCK_FILE,"utf8"));if(d.salt&&d.hash){salt=d.salt;hash=d.hash}}catch{}
 if(!salt){salt=crypto.randomBytes(16).toString("hex");hash=hashPin(DEMO_PIN,salt)}
 return {id:"demo",name:"Goodluck demo vault",salt,hash,quota:QUOTA_BYTES,created:new Date().toISOString(),demo:true};
}
function loadVaults(){
 try{const d=JSON.parse(fs.readFileSync(VAULTS_FILE,"utf8"));if(Array.isArray(d)&&d.length&&d.some(v=>v.id==="demo"))return d}catch{}
 return [demoVault()];
}
let vaults=loadVaults();
function persistVaults(){writeJson600(VAULTS_FILE,vaults)}
function findVault(nameOrId){
 const key=vaultKey(nameOrId);
 if(!key||key==="demo"||key==="goodluck demo vault")return vaults.find(v=>v.id==="demo");
 return vaults.find(v=>v.id===nameOrId||vaultKey(v.name)===key)||null;
}
function setVaultPin(vault,pin){vault.salt=crypto.randomBytes(16).toString("hex");vault.hash=hashPin(pin,vault.salt);persistVaults()}
function checkVaultPin(vault,pin){if(!vault)return false;const a=Buffer.from(hashPin(pin,vault.salt),"hex"),b=Buffer.from(vault.hash,"hex");return a.length===b.length&&crypto.timingSafeEqual(a,b)}
const sessions=new Map();
function sessionToken(req){const c=String(req.headers.cookie||"");const m=c.match(/(?:^|;\s*)rv_session=([A-Za-z0-9_-]{32,})/);return m?m[1]:null}
function sessionVault(req){
 const t=sessionToken(req);if(!t)return null;
 const rec=sessions.get(crypto.createHash("sha256").update(t).digest("hex"));
 if(!rec||rec.exp<=Date.now())return null;
 return vaults.find(v=>v.id===rec.vaultId)||null;
}
function authed(req){return !!sessionVault(req)}
function entryVaultId(h){return h.vaultId||(h.private?"demo":"public")}
function ownsEntry(req,h){if(!h.private)return true;const v=sessionVault(req);return !!v&&v.id===entryVaultId(h)}
function visibleHistory(req){return history.filter(h=>!h.private||ownsEntry(req,h))}
function storageFor(req){
 const v=sessionVault(req);
 if(v)return storageInfo(history.filter(h=>h.private&&entryVaultId(h)===v.id),v.quota||USER_QUOTA_BYTES);
 return storageInfo(history.filter(h=>!h.private),QUOTA_BYTES);
}
function startSession(req,res,vault){const secure=String(req.headers["x-forwarded-proto"]||"").includes("https")||String(req.headers.host||"").endsWith(".sprites.app")?"; Secure":"";const token=crypto.randomBytes(32).toString("base64url");sessions.set(crypto.createHash("sha256").update(token).digest("hex"),{vaultId:vault.id,exp:Date.now()+2*60*60*1000});res.setHeader("set-cookie",`rv_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=7200${secure}`)}
function endSession(req,res){const t=sessionToken(req);if(t)sessions.delete(crypto.createHash("sha256").update(t).digest("hex"));res.setHeader("set-cookie","rv_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0")}
const createHits=new Map();
function createRateLimited(ip){const now=Date.now();const arr=(createHits.get(ip)||[]).filter(t=>now-t<60*60*1000);arr.push(now);createHits.set(ip,arr);return arr.length>5}
// Correction learning: hints scoped to one vault, never shared across users.
function loadJsonList(file){try{const d=JSON.parse(fs.readFileSync(file,"utf8"));if(Array.isArray(d))return d}catch{}return []}
let corrections=loadJsonList(CORRECTIONS_FILE);
let recycleQueue=loadJsonList(RECYCLE_FILE);
const ACTIVITY_FILE=process.env.ACTIVITY_FILE||path.join(DIR,"activity.json");
export const ACTIVITY_ACTIONS=["filed","upload","ocr","duplicate","injection_quarantined","download","print","ask","share_created","share_viewed","share_download","share_print","share_password_failed","share_revoked","share_expired","pin_unlock","pin_change","vault_created","vault_locked","deleted","correction_learned","calendar_ics","export_csv","recycle_added","recycle_done","storage_quota_warning","recovery_code_created","pin_recovery","recovery_failed"];
export function safeActivityText(v,max=140){return String(v??"").replace(/[<>"'`]/g,"").replace(/[\0-\x1f\x7f]/g," ").replace(/\s+/g," ").trim().slice(0,max)}
export function makeActivity(input={}){
 const action=ACTIVITY_ACTIONS.includes(input.action)?input.action:"filed";
 return {id:Date.now().toString(36)+crypto.randomBytes(4).toString("hex"),at:new Date().toISOString(),action,label:safeActivityText(input.label||action.replace(/_/g," "),60),title:safeActivityText(input.title||"Vault activity"),detail:safeActivityText(input.detail||"",180),vaultId:String(input.vaultId||"public").slice(0,60),private:!!input.private,entryId:/^\d{1,20}$/.test(String(input.entryId||""))?String(input.entryId):null};
}
export function activityVisible(item,sessionVaultId){
 if(!item)return false;
 if(item.vaultId==="public"&&!item.private)return true;
 return !!sessionVaultId&&item.vaultId===sessionVaultId;
}
let activityLog=loadJsonList(ACTIVITY_FILE).filter(x=>x&&ACTIVITY_ACTIONS.includes(x.action)).slice(0,1000);
function persistActivity(){writeJson600(ACTIVITY_FILE,activityLog)}
export function recordActivity(input){
 try{const item=makeActivity(input);activityLog=[item,...activityLog].slice(0,1000);persistActivity();return item}catch{return null}
}
function entryActivity(req,action,h,label,detail){
 return recordActivity({action,label,title:h?h.title:"Vault activity",detail,vaultId:h?entryVaultId(h):(sessionVault(req)?.id||"public"),private:h?!!h.private:!!sessionVault(req),entryId:h?h.id:null});
}
function visibleActivity(req,limit=80){
 const v=sessionVault(req);
 return activityLog.filter(x=>activityVisible(x,v?v.id:null)).slice(0,Math.min(200,Math.max(1,limit))).map(({vaultId,...rest})=>({...rest,scope:rest.private?"private":"public"}));
}
function quotaActivity(req,priv){
 const st=storageFor(req);
 if(st.nearQuota)recordActivity({action:"storage_quota_warning",label:"Storage quota warning",title:priv?"Your vault storage":"Demo vault storage",detail:`${st.usedMB} MB of ${st.quotaMB} MB used (${st.percent}%). Delete private entries to free space.`,vaultId:priv?(sessionVault(req)?.id||"public"):"public",private:!!priv});
}

function persistCorrections(){writeJson600(CORRECTIONS_FILE,corrections)}
function persistRecycle(){writeJson600(RECYCLE_FILE,recycleQueue)}
export function sanitizeCorrection(c){
 if(!c||typeof c!=="object")return {};
 const out={};
 if(typeof c.person==="string"&&c.person.trim())out.person=c.person.replace(/[<>"']/g,"").trim().slice(0,80);
 if(typeof c.amount==="string"&&/(\$|USD|NGN|£|€)\s?[\d,]+/.test(c.amount))out.amount=c.amount.trim().slice(0,30);
 if(typeof c.due==="string"&&c.due.trim()&&c.due.length<=40)out.due=c.due.replace(/[<>"']/g,"").trim();
 return out;
}
export function applyCorrections(meta,corr){
 const c=sanitizeCorrection(corr);const out={...meta};
 if(c.person)out.person=c.person;
 if(c.amount)out.amount=c.amount;
 if(c.due){out.due=c.due;out.reminder="Due: "+c.due}
 return out;
}
export function applyCorrectionHints(meta,text,hints){
 let out={...meta};const applied=[];
 for(const h of hints||[]){
  if(h.field==="person"&&out.person&&vaultKey(out.person)===vaultKey(h.from)&&h.to){out.person=h.to;applied.push("person: "+h.from+" to "+h.to)}
  else if((h.field==="amount"||h.field==="due")&&!out[h.field]&&h.layout&&String(text||"").toLowerCase().includes(h.layout)){out[h.field]=h.to;if(h.field==="due")out.reminder="Due: "+h.to;applied.push(h.field+" hint from your correction")}
 }
 return {meta:out,applied};
}
function learnCorrections(vaultId,origMeta,corr,text){
 const c=sanitizeCorrection(corr);if(!vaultId||!Object.keys(c).length)return [];
 const layout=String(origMeta.person||origMeta.type||"").toLowerCase().slice(0,40);
 const made=[];
 for(const field of ["person","amount","due"]){
  if(!c[field])continue;
  const from=origMeta[field]||"";
  if(String(from)===String(c[field]))continue;
  const hint={id:Date.now().toString(36)+crypto.randomBytes(3).toString("hex"),vaultId,field,from:String(from),to:c[field],layout,created:new Date().toISOString()};
  corrections=[hint,...corrections.filter(x=>!(x.vaultId===vaultId&&x.field===field&&vaultKey(x.from)===vaultKey(hint.from)))].slice(0,300);
  made.push(hint);
 }
 if(made.length)persistCorrections();
 return made;
}
function hintsFor(req){const v=sessionVault(req);return v?corrections.filter(c=>c.vaultId===v.id):[]}
const pinHits=new Map();
function pinRateLimited(ip){const now=Date.now();const arr=(pinHits.get(ip)||[]).filter(t=>now-t<5*60*1000);arr.push(now);pinHits.set(ip,arr);return arr.length>8}
async function readJson(req,max=8192){const chunks=[];let size=0;for await(const c of req){size+=c.length;if(size>max)throw new Error("too large");chunks.push(c)}return JSON.parse(Buffer.concat(chunks).toString("utf8")||"{}")}
export const escHtml = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
export function findEntry(id) {
  if (!/^\d{1,20}$/.test(String(id || ""))) return null;
  return history.find(h => String(h.id) === String(id)) || null;
}
function publicEntry(h) {
  const { text, strong, storedFile, byteHash: _bh, vaultId: _vid, ...rest } = h;
  const meta = rest.reminder ? rest : { ...rest, ...extract(text || "") };
  const { text: _t, strong: _s, storedFile: _f, byteHash: _b, ...clean } = meta;
  const understanding=clean.understanding||understand(text||"",clean);const tags=clean.tags||smartTags(text||"",clean);const fc=fieldConfidence(text||"",clean,!!h.ocr,h.ocrQuality);return { ...clean, tags, size:entrySize(h), sizeKB:Math.round(entrySize(h)/102.4)/10, private:!!h.private, understanding, fieldConfidence:fc, dueDate:understanding.dueDate, keySafe: true, nextAction: nextAction(clean), download: "/api/download?id=" + h.id, print: "/print?id=" + h.id, ics:(understanding.dueDate?"/api/reminder.ics?id="+h.id:null), receipt: receiptText(clean), shares: shares.filter(x=>String(x.entryId)===String(h.id)&&!x.revoked).map(x=>({id:x.id,views:x.views,expiresAt:x.expiresAt,password:!!x.passwordHash})) };
}
export function printHtml(h) {
  const e = publicEntry(h);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escHtml(e.title)} - Report Vault</title><style>body{font-family:Georgia,serif;background:#f7f0df;color:#17352a;margin:0;padding:32px}.sheet{max-width:820px;margin:auto;background:#fffaf0;border:2px solid #14532d;padding:36px}.seal{width:84px;height:84px;border-radius:50%;background:#c9972f;border:4px double #0d2b1f;display:grid;place-items:center;font-weight:bold;text-align:center;margin:0 auto 18px}h1{text-align:center;color:#0d2b1f}.meta{line-height:1.7;border-top:1px solid #d8c9a3;border-bottom:1px solid #d8c9a3;padding:14px 0}pre{white-space:pre-wrap;font:17px/1.65 Georgia,serif;background:white;border:1px solid #d8c9a3;padding:22px}.note{color:#52665c}@media print{body{background:white;padding:0}.sheet{border:none}button{display:none}}</style></head><body><main class="sheet"><div class="seal">VAULT<br>SEAL</div><h1>${escHtml(e.title)}</h1><p class="meta">Filed: ${escHtml(e.filed)}<br>Folder: ${escHtml(e.folder)}<br>Verdict: ${escHtml(e.verdict)}<br>Fingerprint: ${escHtml(e.fingerprint || "")}${e.amount ? "<br>Amount: " + escHtml(e.amount) : ""}${e.reminder ? "<br>Reminder: " + escHtml(e.reminder) : ""}${e.boxFolder ? "<br>Box: " + escHtml(e.boxFolder) + (e.boxFileId ? " file " + escHtml(e.boxFileId) : "") : ""}<br>Key safe: yes, sealed in connector</p><h2>Original document</h2>${h.storedFile && h.ext && h.ext !== "txt" ? `<p class="note">Exact ${escHtml(h.ext.toUpperCase())} original stored (${escHtml(h.size || "")} bytes). Use Download original for exact bytes. ${escHtml(h.extractNote || "")}</p>` : `<pre>${escHtml(h.text || "")}</pre>`}<p class="note">Printed from Report Vault. ${e.private?"Private vault document. PIN session required.":"Public demo document. Anyone with this link can print it."}</p><button onclick="window.print()">Print this page</button></main></body></html>`;
}


const SHARES_FILE=process.env.SHARES_FILE||path.join(DIR,"shares.json");
function loadShares(){try{const d=JSON.parse(fs.readFileSync(SHARES_FILE,"utf8"));if(Array.isArray(d))return d}catch{}return []}
let shares=loadShares();
function persistShares(){const tmp=SHARES_FILE+".tmp";fs.writeFileSync(tmp,JSON.stringify(shares,null,1),{mode:0o600});fs.renameSync(tmp,SHARES_FILE)}
export function shareTokenHash(token){return crypto.createHash("sha256").update(String(token)).digest("hex")}
export function shareExpiryHours(h){const n=Number(h);return [1,24,168,720].includes(n)?n:168}
export function findShare(token){
 if(!/^[A-Za-z0-9_-]{24,64}$/.test(String(token||"")))return null;
 const hash=shareTokenHash(token);
 return shares.find(x=>!x.revoked&&x.tokenHash===hash&&x.expiresAt>Date.now())||null;
}
const shareSessions=new Map();
function shareAuthed(req,share){
 if(!share.passwordHash)return true;
 const c=String(req.headers.cookie||"");
 const m=c.match(new RegExp("(?:^|;\\s*)rv_share_"+share.id+"=([A-Za-z0-9_-]{32,})"));
 if(!m)return false;
 const exp=shareSessions.get(crypto.createHash("sha256").update(m[1]).digest("hex"));
 return !!exp&&exp>Date.now();
}
function startShareSession(req,res,share){
 const secure=String(req.headers["x-forwarded-proto"]||"").includes("https")||String(req.headers.host||"").endsWith(".sprites.app")?"; Secure":"";
 const token=crypto.randomBytes(32).toString("base64url");
 shareSessions.set(crypto.createHash("sha256").update(token).digest("hex"),Date.now()+2*60*60*1000);
 res.setHeader("set-cookie",`rv_share_${share.id}=${token}; HttpOnly; SameSite=Strict; Path=/share; Max-Age=7200${secure}`);
}
const sharePwHits=new Map();
function sharePwLimited(key){const now=Date.now();const arr=(sharePwHits.get(key)||[]).filter(t=>now-t<5*60*1000);arr.push(now);sharePwHits.set(key,arr);return arr.length>8}
function sharePageShell(title,body){
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escHtml(title)} - Report Vault share</title><style>
 body{margin:0;font-family:Inter,ui-sans-system,system-ui,sans-serif;background:linear-gradient(180deg,#06231a,#0c5a36 320px,#eef4ef 640px,#fff);color:#10231b;font-size:17px;line-height:1.6}
 .wrap{max-width:760px;margin:auto;padding:34px 18px 56px}.brand{color:#fff;font-family:Georgia,serif;font-weight:900;letter-spacing:.1em;margin-bottom:22px}.brand span{color:#f2d492}
 .card{background:#fff;border-radius:24px;padding:28px;box-shadow:0 30px 70px rgba(0,0,0,.28)}
 .seal{width:84px;height:84px;border-radius:50%;background:radial-gradient(circle at 32% 28%,#fff3c4,#e5b84f 48%,#a87d1f);color:#06231a;display:grid;place-items:center;font-weight:900;text-align:center;margin:0 auto 16px;border:4px double #06231a;letter-spacing:.06em}
 h1{font-family:Georgia,serif;font-size:clamp(30px,8vw,44px);line-height:1.12;color:#06231a;margin:8px 0;overflow-wrap:break-word}
 .meta{color:#52665c}pre{white-space:pre-wrap;font:16px/1.65 ui-monospace,Menlo,monospace;background:#fffaf0;border:1px solid #d8c9a3;border-radius:14px;padding:18px;overflow-wrap:anywhere}
 .actions{display:grid;grid-template-columns:1fr;gap:11px;margin-top:16px}@media(min-width:640px){.actions{grid-template-columns:1fr 1fr}}
 .btn{display:flex;align-items:center;justify-content:center;min-height:54px;border:2px solid #0c5a36;background:#0c5a36;color:#fff;padding:14px;border-radius:13px;font-weight:900;text-decoration:none;text-align:center;cursor:pointer;font:inherit}
 .btn.alt{background:#fff;color:#0c5a36}input{width:100%;min-height:56px;padding:14px;border:2px solid #d7ded8;border-radius:12px;font:17px Inter,system-ui,sans-serif;box-sizing:border-box}
 .err{color:#a52a2a;font-weight:900}.note{background:#edf6ec;border-left:6px solid #0c5a36;border-radius:12px;padding:14px 16px}
 </style></head><body><main class="wrap"><div class="brand">REPORT <span>VAULT</span> · Shared document</div><section class="card"><div class="seal">SEALED<br>SHARE</div>${body}</section></main></body></html>`;
}
export function sharePasswordPage(error,token){
 return sharePageShell("Password needed",`<h1>This shared document is password protected.</h1><p class="meta">Only the sender and the person they gave the password to should open it. Enter the password to view, download or print the original.</p>${error?`<p class="err">${escHtml(error)}</p>`:""}<form method="post" action="/share/${escHtml(token||"")}/unlock"><label><strong>Share password</strong><input type="password" name="password" autocomplete="current-password" required></label><div class="actions"><button class="btn" type="submit">Open shared document</button></div></form><p class="meta">No account needed. Wrong passwords are rate limited.</p>`);
}
export function shareViewPage(h,share,token){
 const e=publicEntry(h);
 return sharePageShell(e.title,`<h1>${escHtml(e.title)}</h1><p class="meta">Filed ${escHtml(e.filed)} · ${escHtml(e.type)} · Folder ${escHtml(e.folder)}${e.amount?" · "+escHtml(e.amount):""}${e.reminder?"<br>"+escHtml(e.reminder):""}<br>Shared link views: ${escHtml(share.views)} · Expires ${escHtml(new Date(share.expiresAt).toISOString().slice(0,10))}</p><p class="note">You are viewing a document the owner chose to share. Download returns the exact original.</p>${h.storedFile&&h.ext&&h.ext!=="txt"?`<p class="meta">Exact ${escHtml(h.ext.toUpperCase())} original (${escHtml(h.size||"")} bytes). Use Download original for exact bytes.</p>`:`<pre>${escHtml(h.text||"")}</pre>`}<div class="actions"><a class="btn" href="/share/${escHtml(token)}/download">Download original</a><a class="btn alt" target="_blank" rel="noopener" href="/share/${escHtml(token)}/print">Print view</a></div>`);
}

let gatewayCache = null;
async function boxGateway() {
  if (process.env.BOX_GATEWAY) return process.env.BOX_GATEWAY.replace(/\/$/, "");
  if (gatewayCache) return gatewayCache;
  const r = await fetch("http://sprite.internal/v1/gateway/list", { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error("gateway list " + r.status);
  const d = await r.json();
  const box = (d.connections || []).find(c => c.provider === "box");
  if (!box?.gateway_base_url) throw new Error("box connector not connected");
  gatewayCache = box.gateway_base_url.replace(/\/$/, "");
  return gatewayCache;
}
async function boxJson(gw, method, p, body) {
  const r = await fetch(gw + p, { signal: AbortSignal.timeout(15000), method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  let d = null; try { d = JSON.parse(t); } catch {}
  return { status: r.status, data: d };
}
async function ensureFolder(gw, name, parentId) {
  const made = await boxJson(gw, "POST", "/2.0/folders", { name, parent: { id: parentId } });
  if (made.status >= 200 && made.status < 300 && made.data?.id) return made.data.id;
  if (made.status === 409) {
    const list = await boxJson(gw, "GET", `/2.0/folders/${parentId}/items?limit=1000&fields=id,name,type`);
    const hit = (list.data?.entries || []).find(e => e.type === "folder" && e.name === name);
    if (hit) return hit.id;
  }
  throw new Error("box folder " + made.status);
}
async function fileToBoxLive(doc, text, opts = {}) {
  const gw = await boxGateway();
  const root = await ensureFolder(gw, "Report Vault", "0");
  const folderId = await ensureFolder(gw, doc.folder, root);
  const name = opts.name || safeName(doc.title, doc.strong);
  const form = new FormData();
  form.append("attributes", JSON.stringify({ name, parent: { id: folderId } }));
  form.append("file", new Blob([opts.bytes || text], { type: opts.mime || "text/plain" }), name);
  const r = await fetch(gw + "/upload/files/content", { signal: AbortSignal.timeout(30000), method: "POST", body: form });
  const t = await r.text();
  let d = null; try { d = JSON.parse(t); } catch {}
  if (r.status === 409) return { ok: true, mode: "live-box", folder: `Report Vault/${doc.folder}`, folderId, name, note: "already in Box" };
  if (!r.ok) throw new Error("box upload " + r.status);
  const entry = d?.entries?.[0] || {};
  let sharedLink = null, shareNote = null;
  if (entry.id && !opts.private) {
    try {
      const sh = await boxJson(gw, "PUT", `/2.0/files/${entry.id}`, { shared_link: { access: "open" } });
      sharedLink = sh.data?.shared_link?.url || null;
      if (!sharedLink) shareNote = "Box shared link not available on this plan or connector scope. File id and folder shown.";
    } catch { shareNote = "Box shared link attempt failed. File id and folder shown."; }
  }
  return { ok: true, mode: "live-box", folder: `Report Vault/${doc.folder}`, folderId, fileId: entry.id || null, name: entry.name || name, sharedLink, shareNote };
}

export function boxDeleteGuard(fileId){return /^\d{1,30}$/.test(String(fileId||""))}
export async function deleteFromBoxLive(fileId){
 if(!boxDeleteGuard(fileId))return {attempted:false,ok:false,recycleBin:false,note:"No Box file id on this entry, nothing to move to Box recycle bin."};
 try{
  const gw=await boxGateway();
  const r=await fetch(gw+`/2.0/files/${fileId}`,{signal:AbortSignal.timeout(15000),method:"DELETE"});
  const t=await r.text().catch(()=>"");
  if(r.status===204||r.ok)return {attempted:true,ok:true,status:r.status,recycleBin:true,fileId:String(fileId),note:"Box copy moved to Box recycle bin (trash). Box keeps deleted files there for 30 days, restore it in Box if needed."};
  return {attempted:true,ok:false,status:r.status,recycleBin:false,fileId:String(fileId),note:`Box gateway blocked delete (status ${r.status}). Box copy file ${fileId} still in Box. Open Box, select the file, delete it there and it goes to the Box recycle bin for 30 days.`};
 }catch(e){
  return {attempted:true,ok:false,status:null,recycleBin:false,fileId:String(fileId),note:`Box delete attempt failed: ${String(e.message||e).slice(0,100)}. Box copy file ${fileId} still in Box. Delete it in Box web and it goes to the recycle bin for 30 days.`};
 }
}
const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < 60000);
  arr.push(now); hits.set(ip, arr);
  return arr.length > 30;
}
let queue = Promise.resolve();
function serial(fn) { const run = queue.then(fn, fn); queue = run.catch(() => {}); return run; }

function send(res, code, body, type = "application/json; charset=utf-8") {
  const cookie = res.getHeader("set-cookie");
  res.writeHead(code, {
    ...(cookie ? { "set-cookie": cookie } : {}),
    "content-type": type,
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; form-action 'self'",
  });
  res.end(body);
}
const json = (res, code, obj) => send(res, code, JSON.stringify(obj));

async function handleFile(req, res) {
  if (rateLimited(req.socket.remoteAddress || "?")) return json(res, 429, { ok: false, error: "Too many filings. Wait a minute." });
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > MAX_BODY) return json(res, 413, { ok: false, error: "Document too large. Text up to 32 KB." }); chunks.push(c); }
  let payload;
  try { payload = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return json(res, 400, { ok: false, error: "Send JSON with a text field." }); }
  const text = typeof payload.text === "string" ? payload.text.trim() : "";
  const checkOnly = payload.checkOnly === true;
  const priv = payload.private === true;
  const sessVault=sessionVault(req);
  if (priv && !sessVault) return json(res, 401, { ok: false, error: "Unlock your vault first, or create your own vault with name and PIN." });
  const quotaPool=priv?history.filter(h=>h.private&&entryVaultId(h)===sessVault.id):history.filter(h=>!h.private);
  const quotaLimit=priv?(sessVault.quota||USER_QUOTA_BYTES):QUOTA_BYTES;
  if (storageInfo(quotaPool,quotaLimit).usedBytes + Buffer.byteLength(text,"utf8") > quotaLimit) { recordActivity({action:"storage_quota_warning",label:"Storage quota full",title:priv?"Your vault storage":"Demo vault storage",detail:"Filing blocked. Storage quota is full, delete private entries to free space.",vaultId:priv?sessVault.id:"public",private:priv}); return json(res, 413, { ok: false, error: "Your vault storage quota is full. Delete private entries to free space." }); }
  if (!text) return json(res, 400, { ok: false, error: "Paste a document first." });
  if (/[\0-\x08\x0b\x0c\x0e-\x1f]/.test(text)) return json(res, 400, { ok: false, error: "Text documents only." });

  return serial(async () => {
    const inj = injectionCheck(text);
    const pool = visibleHistory(req);
    const d = dedup(text, pool);
    const strong = strongFingerprint(text);
    const exactStrong = pool.find(h => h.strong === strong);
    const verdict = exactStrong ? "exact duplicate" : d.verdict;
    const rawMeta = extract(text);
    const hinted = applyCorrectionHints(rawMeta, text, hintsFor(req));
    const corr = sanitizeCorrection(payload.corrections);
    const meta = { ...applyCorrections(hinted.meta, corr), strong };
    const understanding = understand(text, meta);
    const base = { ok: true, verdict, change: exactStrong ? "Same content already sealed." : d.change, diff: versionDiff(exactStrong||d.match,text,meta), tags: smartTags(text,meta), fieldConfidence: fieldConfidence(text,meta,false), storage: storageFor(req), correctionHintApplied: hinted.applied, editable: {person:meta.person,amount:meta.amount,due:meta.due}, understanding, summary: vaultSummary(visibleHistory(req)),
      match: (exactStrong || d.match) ? publicEntry(exactStrong || d.match) : null,
      meta: { type: meta.type, folder: meta.folder, amount: meta.amount, date: meta.date, person: meta.person, title: meta.title, due: meta.due, reminder: meta.reminder },
      injection: inj, keyOnSprite: false, keyExposed: false, nextAction: nextAction(meta), recap: yearRecap(visibleHistory(req)), comparison: comparisonProof() };

    if (checkOnly) { recordActivity({action:"duplicate",label:"Duplicate check",title:meta.title,detail:"Check only. Verdict: "+verdict+". Nothing filed.",vaultId:priv?sessVault.id:"public",private:priv,entryId:(exactStrong||d.match)?.id}); return json(res, 200, { ...base, filed: false, activity:visibleActivity(req) }); }
    if (inj.blocked) {
      const entry = { id: Date.now(), private: priv, vaultId: priv?sessVault.id:"public", title: "Injected document quarantined", text: "[quarantined injection, content not stored]", filed: new Date().toISOString().slice(0, 10), verdict: "injection blocked", ...meta, title: "Injected document quarantined", strong };
      if (!exactStrong) { history = [entry, ...history]; persist(); }
      entryActivity(req,"injection_quarantined",entry,"Injection quarantined","Malicious document quarantined before any Box write. Content not stored, key never on Sprite.");
      return json(res, 200, { ...base, filed: false, quarantined: true, box: { ok: false, mode: "quarantine", reason: "Injection quarantined before any Box write. Key never on Sprite." }, history: visibleHistory(req).map(publicEntry), activity:visibleActivity(req) });
    }
    if (verdict === "exact duplicate") {
      const dup = exactStrong || d.match; const dupVisible = !!dup; entryActivity(req,"duplicate",dup,"Duplicate caught","Exact duplicate caught. No second Box write."); return json(res, 200, { ...base, filed: false, entry: dupVisible ? publicEntry(dup) : null, receipt: dupVisible ? receiptText(publicEntry(dup)) : null, box: { ok: true, mode: "live-box", note: "Duplicate caught. No second Box write." }, history: visibleHistory(req).map(publicEntry), activity:visibleActivity(req) });
    }
    let box;
    try { box = await fileToBoxLive(meta, text, { private: priv }); }
    catch (e) { box = { ok: false, mode: "live-box-error", reason: "Box write failed: " + String(e.message || e).slice(0, 120) }; }
    const entry = { id: Date.now(), private: priv, vaultId: priv?sessVault.id:"public", corrected: !!Object.keys(corr).length, understanding, title: meta.title, text, filed: new Date().toISOString().slice(0, 10), verdict, ...meta, boxFileId: box.fileId || null, boxFolder: box.folder || null };
    history = [entry, ...history]; persist();
    const learnedHints = sessVault ? learnCorrections(sessVault.id, rawMeta, corr, text) : [];
    entryActivity(req,"filed",entry,priv?"Private document filed":"Document filed",(box.ok?"Filed live in Box. ":"Stored in vault history. ")+"Folder "+meta.folder+", verdict "+verdict+".");
    if(learnedHints.length)entryActivity(req,"correction_learned",entry,"Correction learned","Learned "+learnedHints.map(h=>h.field).join(", ")+" inside this vault.");
    quotaActivity(req,priv);
    return json(res, 200, { ...base, learnedHints: learnedHints.map(h=>h.field), filed: box.ok, box, entry: publicEntry(entry), receipt: receiptText(publicEntry(entry), box), history: visibleHistory(req).map(publicEntry), activity:visibleActivity(req) });
  });
}

async function handleUpload(req, res) {
  if (rateLimited(req.socket.remoteAddress || "?")) return json(res, 429, { ok: false, error: "Too many uploads. Wait a minute." });
  let filename = "document.txt";
  try { filename = decodeURIComponent(String(req.headers["x-filename"] || filename)).slice(0, 160); } catch {}
  filename = path.basename(filename.replace(/\\/g, "/"));
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > MAX_UPLOAD) return json(res, 413, { ok: false, error: "File too large. Originals up to 5 MB in this demo." }); chunks.push(c); }
  const buf = Buffer.concat(chunks);
  const v = validateUpload(filename, buf);
  if (!v.ok) return json(res, 400, { ok: false, error: v.error });
  const priv = String(req.headers["x-private"]||"") === "1";
  const sessVault=sessionVault(req);
  if (priv && !sessVault) return json(res, 401, { ok: false, error: "Unlock your vault first, or create your own vault with name and PIN." });
  const quotaPool=priv?history.filter(h=>h.private&&entryVaultId(h)===sessVault.id):history.filter(h=>!h.private);
  const quotaLimit=priv?(sessVault.quota||USER_QUOTA_BYTES):QUOTA_BYTES;
  if (storageInfo(quotaPool,quotaLimit).usedBytes + buf.length > quotaLimit) { recordActivity({action:"storage_quota_warning",label:"Storage quota full",title:priv?"Your vault storage":"Demo vault storage",detail:"Upload blocked. Storage quota is full, delete private entries to free space.",vaultId:priv?sessVault.id:"public",private:priv}); return json(res, 413, { ok: false, error: "Your vault storage quota is full. Delete private entries to free space." }); }
  return serial(async () => {
    const hash = byteHash(buf);
    const { text, note, ocr, ocrQuality, ocrMethod, ocrAttempts } = await extractUploadTextOcr(v.ext, buf, filename);
    const titleFromFile = filename.replace(/\.[A-Za-z0-9]+$/, "").replace(/[-_]+/g, " ").trim() || "Uploaded document";
    const metaText = text || titleFromFile;
    const inj = injectionCheck(metaText + " " + filename);
    const rawMeta = extract(metaText);
    const hinted = applyCorrectionHints(rawMeta, metaText, hintsFor(req));
    let corr={}; try{corr=sanitizeCorrection({person:decodeURIComponent(String(req.headers["x-correct-person"]||"")),amount:decodeURIComponent(String(req.headers["x-correct-amount"]||"")),due:decodeURIComponent(String(req.headers["x-correct-due"]||""))})}catch{}
    const meta = { ...applyCorrections(hinted.meta, corr), title: text ? extract(text).title : titleFromFile, strong: hash };
    if (!text) { const fromName = extract(titleFromFile); meta.type = fromName.type; meta.folder = fromName.folder; }
    const pool = visibleHistory(req);
    const exact = pool.find(h => h.byteHash === hash || h.strong === hash);
    const d = text ? dedup(text, pool) : { verdict: "new", match: null, change: note };
    const verdict = exact ? "exact duplicate" : d.verdict;
    const understanding = understand(metaText, meta);
    const base = { ok: true, verdict, change: exact ? "Same exact original already sealed." : d.change, diff: versionDiff(exact||d.match,metaText,meta), tags: smartTags(metaText,meta), fieldConfidence: fieldConfidence(metaText,meta,!!ocr,ocrQuality), storage: storageFor(req), correctionHintApplied: hinted.applied, editable: {person:meta.person,amount:meta.amount,due:meta.due}, understanding, summary: vaultSummary(visibleHistory(req)), meta: { type: meta.type, folder: meta.folder, amount: meta.amount, date: meta.date, person: meta.person, title: meta.title, due: meta.due, reminder: meta.reminder, ext: v.ext, size: buf.length, extractNote: note, ocr: !!ocr, ocrQuality: ocrQuality??null, ocrMethod: ocrMethod||null, ocrAttempts: ocrAttempts||[] }, injection: inj, keyOnSprite: false, keyExposed: false, nextAction: nextAction(meta), comparison: comparisonProof() };
    if (inj.blocked) {
      const entry = { id: Date.now(), private: priv, vaultId: priv?sessVault.id:"public", title: "Injected upload quarantined", text: "[quarantined injection, content not stored]", filed: new Date().toISOString().slice(0, 10), verdict: "injection blocked", ...meta, title: "Injected upload quarantined" };
      if (!exact) { history = [entry, ...history]; persist(); }
      entryActivity(req,"injection_quarantined",entry,"Injected upload quarantined","Upload quarantined before any Box write. Content not stored, key never on Sprite.");
      return json(res, 200, { ...base, filed: false, quarantined: true, recap: yearRecap(visibleHistory(req)), history: visibleHistory(req).map(publicEntry), activity:visibleActivity(req) });
    }
    if (exact) { const ev=true; entryActivity(req,"duplicate",exact,"Duplicate original caught","Exact original duplicate caught. No second Box write."); return json(res, 200, { ...base, filed: false, entry: ev?publicEntry(exact):null, receipt: ev?receiptText(publicEntry(exact)):null, box: { ok: true, mode: "live-box", note: "Exact original duplicate caught. No second Box write." }, recap: yearRecap(visibleHistory(req)), history: visibleHistory(req).map(publicEntry), activity:visibleActivity(req) }); }
    const id = Date.now();
    const storedName = safeFileName(filename, hash, v.ext);
    const storedFile = id + "-" + storedName;
    fs.writeFileSync(path.join(FILES_DIR, storedFile), buf);
    let box;
    try { box = await fileToBoxLive(meta, text, { bytes: buf, mime: v.mime, name: storedName, private: priv }); }
    catch (e) { box = { ok: false, mode: "live-box-error", reason: "Box write failed: " + String(e.message || e).slice(0, 120) }; }
    const entry = { id, private: priv, vaultId: priv?sessVault.id:"public", corrected: !!Object.keys(corr).length, understanding, ocr: !!ocr, ocrQuality: ocrQuality??null, title: meta.title, text: text || ("[" + v.ext.toUpperCase() + " original: " + filename + ". " + note + "]"), filed: new Date().toISOString().slice(0, 10), verdict, ...meta, ext: v.ext, mime: v.mime, size: buf.length, fileName: filename, storedFile, byteHash: hash, extractNote: note, boxFileId: box.fileId || null, boxFolder: box.folder || null };
    history = [entry, ...history]; persist();
    const learnedHints = sessVault ? learnCorrections(sessVault.id, rawMeta, corr, metaText) : [];
    entryActivity(req,ocr?"ocr":"upload",entry,ocr?"Scanned original OCR sealed":"Exact original uploaded",(box.ok?"Filed live in Box. ":"Stored exact on Sprite. ")+v.ext.toUpperCase()+" "+buf.length+" bytes"+(ocr?", OCR quality "+ocrQuality+"/100":"")+".");
    if(learnedHints.length)entryActivity(req,"correction_learned",entry,"Correction learned","Learned "+learnedHints.map(h=>h.field).join(", ")+" inside this vault.");
    quotaActivity(req,priv);
    return json(res, 200, { ...base, learnedHints: learnedHints.map(h=>h.field), filed: box.ok, storedExact: true, box, entry: publicEntry(entry), receipt: receiptText(publicEntry(entry), box), recap: yearRecap(visibleHistory(req)), history: visibleHistory(req).map(publicEntry), activity:visibleActivity(req) });
  });
}
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://x");
    if (req.method === "GET" && STATIC[url.pathname]) {
      const [file, type] = STATIC[url.pathname];
      return send(res, 200, fs.readFileSync(path.join(DIR, file)), type);
    }
    if (req.method === "GET" && url.pathname === "/api/history") { const vis=visibleHistory(req); return json(res, 200, { ok: true, mode: "live", vault: sessionVault(req)?sessionVault(req).name:"Goodluck vault", currentVault: sessionVault(req)?{id:sessionVault(req).id,name:sessionVault(req).name,demo:!!sessionVault(req).demo}:null, privateLocked: !authed(req), unlocked: authed(req), history: vis.map(publicEntry), storage: storageFor(req), recycleQueue: sessionVault(req)?recycleQueue.filter(x=>x.vaultId===sessionVault(req).id&&!x.done):[], demoPin: DEMO_PIN, recap: yearRecap(vis), summary: vaultSummary(vis), comparison: comparisonProof(), activity: visibleActivity(req) }); }
    if (req.method === "GET" && url.pathname === "/api/activity") {
      if (rateLimited(req.socket.remoteAddress || "?")) return json(res, 429, { ok: false, error: "Too many activity requests. Wait a minute." });
      const filter=String(url.searchParams.get("filter")||"all").slice(0,40);
      const groups={all:null,filing:["filed","upload","ocr","duplicate","injection_quarantined"],share:["share_created","share_viewed","share_download","share_print","share_password_failed","share_revoked","share_expired"],security:["pin_unlock","pin_change","vault_created","vault_locked","deleted","correction_learned","recovery_code_created","pin_recovery","recovery_failed"],use:["download","print","ask","calendar_ics","export_csv"],storage:["storage_quota_warning","recycle_added","recycle_done","deleted"]};
      const allowed=groups[filter]===undefined?null:groups[filter];
      const rows=visibleActivity(req,200).filter(x=>!allowed||allowed.includes(x.action));
      return json(res,200,{ok:true,filter,activity:rows,note:"Private activity shows only inside its unlocked vault. Public demo activity is visible to everyone."});
    }
    if (req.method === "GET" && url.pathname === "/api/search") {
      const q = (url.searchParams.get("q") || "").slice(0, 200);
      const filters={folder:url.searchParams.get("folder")||"",type:url.searchParams.get("type")||"",due:url.searchParams.get("due")||"",tag:url.searchParams.get("tag")||""};
      const pool=filterHistory(visibleHistory(req),filters);
      const results = (q?searchHistory(q, pool):pool).map(publicEntry);
      if(q&&url.searchParams.get("record")!=="0")recordActivity({action:"ask",label:"Asked vault history",title:sessionVault(req)?sessionVault(req).name+" history":"Public demo history",detail:"Plain words ask returned "+results.length+" result"+(results.length===1?"":"s")+". Query text not stored in activity.",vaultId:sessionVault(req)?sessionVault(req).id:"public",private:!!sessionVault(req)});
      return json(res, 200, { ok: true, answer: askAnswer(q, results), filters, results, activity:visibleActivity(req) });
    }
    if (req.method === "GET" && (url.pathname === "/api/download" || url.pathname === "/print")) {
      if (rateLimited(req.socket.remoteAddress || "?")) return json(res, 429, { ok: false, error: "Too many downloads. Wait a minute." });
      const h = findEntry(url.searchParams.get("id"));
      if (!h) return json(res, 404, { ok: false, error: "Document not found." });
      if (h.private && !ownsEntry(req,h)) return json(res, 401, { ok: false, error: "Private entry belongs to another vault or vault is locked. Unlock its vault with PIN." });
      if (url.pathname === "/print") { entryActivity(req,"print",h,"Print view opened","Sealed print view opened for this document."); return send(res, 200, printHtml(h), "text/html; charset=utf-8"); }
      entryActivity(req,"download",h,"Original downloaded","Exact original downloaded from the vault.");
      if (h.storedFile && /^[A-Za-z0-9 _.-]+$/.test(h.storedFile)) {
        const fp = path.join(FILES_DIR, path.basename(h.storedFile));
        if (fs.existsSync(fp)) {
          const name = safeFileName(h.fileName || h.title, h.byteHash || h.strong || "vault", h.ext || "txt");
          res.writeHead(200, { "content-type": h.mime || "application/octet-stream", "content-disposition": `attachment; filename="${name}"`, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-store" });
          return res.end(fs.readFileSync(fp));
        }
      }
      const name = safeName(h.title, h.strong || h.fingerprint || "vault");
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "content-disposition": `attachment; filename="${name}"`, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-store" });
      return res.end(h.text || "");
    }
    if (req.method === "GET" && url.pathname === "/api/health") return json(res, 200, { ok: true, app: "report-vault", entries: visibleHistory(req).length, privateLocked: !authed(req), unlocked: authed(req), vault: sessionVault(req)?sessionVault(req).name:null });
    if (req.method === "GET" && url.pathname === "/api/vault/status") return json(res, 200, { ok: true, pinSet: true, unlocked: authed(req), demoPin: DEMO_PIN, currentVault: sessionVault(req)?{id:sessionVault(req).id,name:sessionVault(req).name,demo:!!sessionVault(req).demo,quotaMB:Math.round((sessionVault(req).quota||USER_QUOTA_BYTES)/1048576),emailMasked:maskEmail(sessionVault(req).email),recoverySet:!!sessionVault(req).recoveryHash}:null, emailRecovery:{available:false,note:"No mail sender is connected to this Sprite demo, so no email recovery link is sent. Recovery code is primary. Optional email is stored only for owner contact."}, vaultCount: vaults.length, storage: storageFor(req) });
    if (req.method === "GET" && url.pathname === "/api/storage") return json(res, 200, { ok: true, storage: storageFor(req) });
    if (req.method === "GET" && url.pathname === "/api/export.csv") {
      if (rateLimited(req.socket.remoteAddress || "?")) return json(res, 429, { ok: false, error: "Too many exports. Wait a minute." });
      recordActivity({action:"export_csv",label:"Vault index exported",title:sessionVault(req)?sessionVault(req).name+" index":"Public demo index",detail:"CSV index exported. Private rows only inside their unlocked vault.",vaultId:sessionVault(req)?sessionVault(req).id:"public",private:!!sessionVault(req)});
      res.writeHead(200,{"content-type":"text/csv; charset=utf-8","content-disposition":'attachment; filename="report-vault-index.csv"',"x-content-type-options":"nosniff","cache-control":"no-store"});
      return res.end(vaultCsv(visibleHistory(req)));
    }
    if (req.method === "GET" && url.pathname === "/api/reminder.ics") {
      const h=findEntry(url.searchParams.get("id")); if(!h) return json(res,404,{ok:false,error:"Document not found."});
      if(h.private&&!ownsEntry(req,h)) return json(res,401,{ok:false,error:"Private entry belongs to another vault or vault is locked."});
      const ics=reminderIcs(publicEntry(h)); if(!ics) return json(res,404,{ok:false,error:"No due date reminder for this document."});
      entryActivity(req,"calendar_ics",h,"Calendar reminder downloaded","Due date reminder .ics downloaded.");
      res.writeHead(200,{"content-type":"text/calendar; charset=utf-8","content-disposition":'attachment; filename="report-vault-reminder.ics"',"x-content-type-options":"nosniff","cache-control":"no-store"});
      return res.end(ics);
    }
    if (req.method === "GET" && url.pathname === "/api/recycle") {
      const v=sessionVault(req); if(!v) return json(res,401,{ok:false,error:"Unlock your vault to see its Box recycle bin queue."});
      return json(res,200,{ok:true,queue:recycleQueue.filter(x=>x.vaultId===v.id),note:"Box gateway blocks delete, so these Box copies wait for manual trash in Box web. Deleted Box files sit in the recycle bin for 30 days."});
    }
    if (req.method === "POST" && (url.pathname.startsWith("/api/vault/")||url.pathname==="/api/correct"||url.pathname==="/api/recycle/done")) {
      if (rateLimited(req.socket.remoteAddress || "?")) return json(res, 429, { ok: false, error: "Too many vault requests. Wait a minute." });
      let payload={}; try { payload = await readJson(req); } catch { return json(res, 400, { ok: false, error: "Send JSON." }); }
      const sess=sessionVault(req);
      if (url.pathname === "/api/vault/logout") { if(sess)recordActivity({action:"vault_locked",label:"Vault locked",title:sess.name,detail:"PIN session locked.",vaultId:sess.id,private:true}); endSession(req,res); return json(res, 200, { ok: true, unlocked: false }); }
      if (url.pathname === "/api/vault/create") {
        if (createRateLimited(req.socket.remoteAddress || "?")) return json(res, 429, { ok: false, error: "Too many vault creations from here. Wait an hour." });
        const name=sanitizeVaultName(payload.name);
        if(!name) return json(res,400,{ok:false,error:"Vault name needs 2 to 40 letters, numbers or spaces."});
        if(!pinValid(payload.pin)) return json(res,400,{ok:false,error:"PIN must be 4 to 8 digits."});
        if(!emailValid(payload.email)) return json(res,400,{ok:false,error:"Email looks invalid, or leave it empty. Email is optional."});
        if(vaults.some(v=>vaultKey(v.name)===vaultKey(name))) return json(res,409,{ok:false,error:"That vault name is taken. Unlock it with its PIN, or pick another name."});
        if(vaults.length>=200) return json(res,429,{ok:false,error:"Demo vault limit reached."});
        const vault={id:"v"+crypto.randomBytes(8).toString("hex"),name,email:normalizeEmail(payload.email),salt:crypto.randomBytes(16).toString("hex"),quota:USER_QUOTA_BYTES,created:new Date().toISOString(),demo:false};
        vault.hash=hashPin(payload.pin,vault.salt);
        const recoveryCode=setRecoveryCode(vault);
        vaults=[...vaults,vault]; persistVaults(); startSession(req,res,vault);
        recordActivity({action:"vault_created",label:"Vault created",title:vault.name,detail:"Own PIN vault created with 25 MB storage. Activity stays inside this vault.",vaultId:vault.id,private:true});
        recordActivity({action:"recovery_code_created",label:"Recovery code created",title:vault.name,detail:"Recovery code shown once and stored hashed. Email recovery link not sent, no mail sender connected.",vaultId:vault.id,private:true});
        return json(res,200,{ok:true,created:true,unlocked:true,recoveryCode,recoveryShownOnce:true,emailStored:!!vault.email,emailMasked:maskEmail(vault.email),emailRecoveryAvailable:false,vault:{id:vault.id,name:vault.name,quotaMB:25},storage:storageInfo([],vault.quota),note:"Your vault is yours. Save the recovery code now, it is shown once and stored hashed. Optional email is stored for owner contact only, no email recovery link is sent from this demo because no mail sender is connected. Private entries, storage, shares and deletes stay inside your vault."});
      }
      if (url.pathname === "/api/vault/recovery-code") {
        if (!sess) return json(res, 401, { ok: false, error: "Unlock your vault first, then create a recovery code." });
        if (sess.demo) return json(res, 409, { ok: false, error: "Demo vault PIN stays 2026 for judges. Create your own vault to get a recovery code." });
        if (payload.confirm !== true) return json(res, 400, { ok: false, error: "Confirm to replace the old recovery code. Old code stops working." });
        const recoveryCode=setRecoveryCode(sess); persistVaults();
        recordActivity({action:"recovery_code_created",label:"Recovery code replaced",title:sess.name,detail:"New recovery code shown once and stored hashed. Old code no longer works.",vaultId:sess.id,private:true});
        return json(res,200,{ok:true,recoveryCode,recoveryShownOnce:true,note:"Save this recovery code now. Shown once, stored hashed, old code stopped."});
      }
      if (url.pathname === "/api/vault/recover") {
        const generic="Recovery failed. Check vault name, recovery code and new PIN, then try again.";
        if (pinRateLimited((req.socket.remoteAddress || "?")+":recover:"+vaultKey(payload.name))) return json(res, 429, { ok: false, error: "Too many recovery tries. Wait five minutes." });
        const vault=findVault(payload.name||"");
        const usable=vault&&!vault.demo?vault:null;
        const codeOk=checkRecoveryCode(usable,payload.recoveryCode);
        if (!usable||!codeOk||!pinValid(payload.newPin)) {
          if(usable)recordActivity({action:"recovery_failed",label:"Recovery failed",title:usable.name,detail:"Forgot PIN recovery failed. Generic error shown, no vault details revealed.",vaultId:usable.id,private:true});
          return json(res,401,{ok:false,error:generic});
        }
        setVaultPin(usable,payload.newPin);
        const recoveryCode=setRecoveryCode(usable); persistVaults(); startSession(req,res,usable);
        recordActivity({action:"pin_recovery",label:"PIN recovered",title:usable.name,detail:"Forgot PIN flow set a new PIN with recovery code. Old PIN and old recovery code stopped.",vaultId:usable.id,private:true});
        recordActivity({action:"recovery_code_created",label:"Recovery code rotated",title:usable.name,detail:"New recovery code shown once after PIN recovery and stored hashed.",vaultId:usable.id,private:true});
        return json(res,200,{ok:true,recovered:true,unlocked:true,recoveryCode,recoveryShownOnce:true,vault:{id:usable.id,name:usable.name},note:"PIN reset. Save the new recovery code now, shown once. Your files stayed tied to this vault, sign in with vault name and new PIN in any browser."});
      }
      if (url.pathname === "/api/vault/change-pin") {
        if (!sess) return json(res, 401, { ok: false, error: "Unlock your vault first, then change its PIN." });
        if (sess.demo) return json(res, 409, { ok: false, error: "Demo vault PIN stays 2026 for judges. Create your own vault above, then change that PIN any time." });
        if (!pinValid(payload.newPin)) return json(res, 400, { ok: false, error: "New PIN must be 4 to 8 digits." });
        setVaultPin(sess,payload.newPin); startSession(req,res,sess);
        recordActivity({action:"pin_change",label:"PIN changed",title:sess.name,detail:"Vault PIN changed by its owner. Old PIN no longer opens it.",vaultId:sess.id,private:true});
        return json(res, 200, { ok: true, pinChanged: true, unlocked: true, vault:{id:sess.id,name:sess.name}, note: "Your vault PIN changed. Old PIN no longer opens it." });
      }
      if (url.pathname === "/api/correct") {
        if(!sess) return json(res,401,{ok:false,error:"Unlock your vault to correct fields. Corrections learn inside your vault only."});
        const h=findEntry(payload.id); if(!h) return json(res,404,{ok:false,error:"Document not found."});
        if(h.private&&!ownsEntry(req,h)) return json(res,401,{ok:false,error:"Only the owning vault can correct this private entry."});
        if(!h.private&&!sess.demo) return json(res,403,{ok:false,error:"Public demo entries can be corrected from the demo vault. Your own private entries correct inside your vault."});
        const corr=sanitizeCorrection(payload.corrections||payload);
        if(!Object.keys(corr).length) return json(res,400,{ok:false,error:"Send a corrected person, amount or due date."});
        const orig={person:h.person,amount:h.amount,due:h.due,type:h.type};
        const fixed=applyCorrections(h,corr);
        h.person=fixed.person;h.amount=fixed.amount;h.due=fixed.due;h.reminder=fixed.reminder;h.corrected=true;
        h.understanding=understand(h.text||"",h); persist();
        const learned=learnCorrections(sess.id,orig,corr,h.text||"");
        recordActivity({action:"correction_learned",label:learned.length?"Correction learned":"Fields corrected",title:h.title,detail:learned.length?"Learned "+learned.map(x=>x.field).join(", ")+" inside this vault.":"Fields corrected inside this vault.",vaultId:sess.id,private:!!h.private,entryId:h.id});
        return json(res,200,{ok:true,corrected:true,learnedHints:learned.map(x=>x.field),entry:publicEntry(h),history:visibleHistory(req).map(publicEntry),note:"Fields fixed. Correction hint saved inside your vault for the same person or layout next time."});
      }
      if (url.pathname === "/api/recycle/done") {
        if(!sess) return json(res,401,{ok:false,error:"Unlock your vault first."});
        if(payload.confirm!==true) return json(res,400,{ok:false,error:"Confirm you trashed the Box copy in Box web."});
        const item=recycleQueue.find(x=>x.id===String(payload.id||"")&&x.vaultId===sess.id&&!x.done);
        if(!item) return json(res,404,{ok:false,error:"Recycle queue item not found in your vault."});
        item.done=true;item.doneAt=new Date().toISOString();persistRecycle();
        recordActivity({action:"recycle_done",label:"Box recycle bin done",title:item.title||"Box copy",detail:"Owner confirmed Box copy trashed. It sits in Box recycle bin for 30 days.",vaultId:sess.id,private:true});
        return json(res,200,{ok:true,done:true,queue:recycleQueue.filter(x=>x.vaultId===sess.id),note:"Marked done. Box copy should now sit in Box recycle bin for 30 days."});
      }
      if (url.pathname === "/api/vault/delete") {
        if (!sess) return json(res, 401, { ok: false, error: "Unlock your vault first." });
        if (payload.confirm !== true) return json(res, 400, { ok: false, error: "Confirm delete to free space." });
        const h=findEntry(payload.id); if(!h) return json(res,404,{ok:false,error:"Document not found."});
        if(!h.private) return json(res,403,{ok:false,error:"Only private entries can be deleted here. Public demo history stays for judges."});
        if(!ownsEntry(req,h)) return json(res,401,{ok:false,error:"Only the owning vault can delete this private entry."});
        return serial(async()=>{
          const freed=entrySize(h);
          const boxDelete=await deleteFromBoxLive(h.boxFileId);
          let recycleItem=null;
          if(h.boxFileId&&!boxDelete.ok){
            recycleItem={id:Date.now().toString(36)+crypto.randomBytes(3).toString("hex"),vaultId:sess.id,boxFileId:String(h.boxFileId),boxFolder:h.boxFolder||null,title:h.title,created:new Date().toISOString(),done:false,checklist:["Open Box web","Find file "+h.boxFileId+" in "+(h.boxFolder||"Report Vault"),"Delete it in Box","It sits in Box recycle bin for 30 days","Come back and mark done"]};
            recycleQueue=[recycleItem,...recycleQueue].slice(0,300);persistRecycle();
            recordActivity({action:"recycle_added",label:"Box recycle queue added",title:h.title,detail:"Box gateway blocked delete. Manual Box trash checklist added, deleted Box files sit in recycle bin for 30 days.",vaultId:sess.id,private:true,entryId:h.id});
          }
          if(h.storedFile&&/^[A-Za-z0-9 _.-]+$/.test(h.storedFile)){try{fs.rmSync(path.join(FILES_DIR,path.basename(h.storedFile)),{force:true})}catch{}}
          history=history.filter(x=>String(x.id)!==String(h.id)); persist();
          recordActivity({action:"deleted",label:"Private entry deleted",title:h.title,detail:"Deleted from vault, freed "+freed+" bytes. "+(boxDelete.ok?"Box copy moved to recycle bin.":"Box copy handling recorded in recycle queue or note."),vaultId:sess.id,private:true,entryId:h.id});
          return json(res,200,{ok:true,deleted:true,freedBytes:freed,boxDelete,recycleItem,recycleQueue:recycleQueue.filter(x=>x.vaultId===sess.id&&!x.done),storage:storageFor(req),history:visibleHistory(req).map(publicEntry),note:"Private entry deleted from your vault. "+boxDelete.note});
        });
      }
      if (!pinValid(payload.pin)) return json(res, 400, { ok: false, error: "PIN must be 4 to 8 digits." });
      if (url.pathname === "/api/vault/setup") {
        // Legacy route: demo vault already exists with default PIN 2026.
        const demo=findVault("demo");
        if(!checkVaultPin(demo,payload.pin)) return json(res,409,{ok:false,error:"Demo vault PIN is 2026. Create your own vault with name and PIN to make it yours."});
        startSession(req,res,demo); recordActivity({action:"pin_unlock",label:"Demo vault unlocked",title:demo.name,detail:"Default demo PIN session started.",vaultId:demo.id,private:true}); return json(res, 200, { ok: true, pinSet: true, unlocked: true, vault:{id:demo.id,name:demo.name,demo:true} });
      }
      if (url.pathname === "/api/vault/unlock") {
        const vault=findVault(payload.name||payload.vault||"demo");
        if (!vault) return json(res, 404, { ok: false, error: "No vault with that name. Create it first, or unlock the demo vault." });
        if (pinRateLimited((req.socket.remoteAddress || "?")+":"+vault.id)) return json(res, 429, { ok: false, error: "Too many PIN tries. Wait five minutes." });
        if (!checkVaultPin(vault,payload.pin)) return json(res, 401, { ok: false, error: "Wrong PIN for that vault." });
        startSession(req,res,vault); recordActivity({action:"pin_unlock",label:"Vault unlocked",title:vault.name,detail:"PIN session started. Private activity visible only in this session.",vaultId:vault.id,private:true}); return json(res, 200, { ok: true, unlocked: true, vault:{id:vault.id,name:vault.name,demo:!!vault.demo}, storage:storageInfo(history.filter(h=>h.private&&entryVaultId(h)===vault.id),vault.quota||USER_QUOTA_BYTES) });
      }
      return json(res, 404, { ok: false, error: "Not found." });
    }

    if (req.method === "POST" && url.pathname === "/api/share/create") {
      if (rateLimited(req.socket.remoteAddress || "?")) return json(res, 429, { ok: false, error: "Too many share requests. Wait a minute." });
      let payload={}; try { payload = await readJson(req); } catch { return json(res, 400, { ok: false, error: "Send JSON." }); }
      const h=findEntry(payload.id); if(!h) return json(res,404,{ok:false,error:"Document not found."});
      if(h.private&&!ownsEntry(req,h)) return json(res,401,{ok:false,error:"Only the owning vault can share this private entry. Unlock its vault first."});
      const password=typeof payload.password==="string"?payload.password:"";
      if(password&&(password.length<4||password.length>64)) return json(res,400,{ok:false,error:"Share password must be 4 to 64 characters, or leave it empty."});
      const hours=shareExpiryHours(payload.expiryHours);
      const token=crypto.randomBytes(24).toString("base64url");
      const salt=password?crypto.randomBytes(16).toString("hex"):null;
      const share={vaultId:entryVaultId(h),id:Date.now().toString(36)+crypto.randomBytes(4).toString("hex"),tokenHash:shareTokenHash(token),entryId:h.id,created:Date.now(),expiresAt:Date.now()+hours*60*60*1000,passwordSalt:salt,passwordHash:password?hashPin(password,salt):null,views:0,revoked:false};
      shares=[share,...shares].slice(0,500); persistShares();
      entryActivity(req,"share_created",h,password?"Password share link created":"Share link created","Expires in "+hours+" hours."+(password?" Recipient needs link and password.":" Anyone with link can view until expiry or revoke."));
      const origin=String(req.headers["x-forwarded-proto"]||"").includes("https")||String(req.headers.host||"").endsWith(".sprites.app")?"https://"+req.headers.host:"http://"+(req.headers.host||"localhost");
      return json(res,200,{ok:true,shareId:share.id,url:origin+"/share/"+token,path:"/share/"+token,expiresAt:share.expiresAt,expiryHours:hours,password:!!password,views:0,note:password?"Password protected share link. Only people with the link and password can open it.":"Share link created. Anyone with this link can view the document until it expires or you revoke it."});
    }
    if (req.method === "POST" && url.pathname === "/api/share/revoke") {
      if (rateLimited(req.socket.remoteAddress || "?")) return json(res, 429, { ok: false, error: "Too many share requests. Wait a minute." });
      let payload={}; try { payload = await readJson(req); } catch { return json(res, 400, { ok: false, error: "Send JSON." }); }
      const share=shares.find(x=>x.id===String(payload.shareId||"")&&!x.revoked);
      if(!share) return json(res,404,{ok:false,error:"Share link not found or already revoked."});
      const h=findEntry(share.entryId);
      const tokenOk=payload.token&&shareTokenHash(payload.token)===share.tokenHash;
      if(h&&h.private&&!ownsEntry(req,h)&&!tokenOk) return json(res,401,{ok:false,error:"Only the owning vault or the share token can revoke this link."});
      if(!tokenOk&&!(h&&ownsEntry(req,h))&&!authed(req)) return json(res,401,{ok:false,error:"Use the share link token or unlock the owning vault to revoke."});
      share.revoked=true; persistShares();
      if(h)entryActivity(req,"share_revoked",h,"Share link revoked","Share link revoked after "+share.views+" views. It now returns not found.");
      return json(res,200,{ok:true,revoked:true,shareId:share.id,views:share.views,note:"Share link revoked. It now returns not found."});
    }
    const shareMatch=url.pathname.match(/^\/share\/([A-Za-z0-9_-]{24,64})(\/(download|print|unlock))?$/);
    if (shareMatch) {
      const token=shareMatch[1], action=shareMatch[3]||"view";
      const share=findShare(token);
      if(!share){
        const expired=shares.find(x=>!x.revoked&&x.tokenHash===shareTokenHash(token)&&x.expiresAt<=Date.now());
        if(expired&&!expired.expiredLogged){expired.expiredLogged=true;persistShares();const eh=findEntry(expired.entryId);if(eh)entryActivity(req,"share_expired",eh,"Share link expired","Share link expired after "+expired.views+" views and stopped working.");}
        return send(res,404,sharePageShell("Link not found",`<h1>This share link is not available.</h1><p class="meta">It may have expired or been revoked by the owner.</p>`),"text/html; charset=utf-8");
      }
      const h=findEntry(share.entryId);
      if(!h) return send(res,404,sharePageShell("Document not found",`<h1>Document not found.</h1>`),"text/html; charset=utf-8");
      if(req.method==="POST"&&action==="unlock"){
        if(sharePwLimited((req.socket.remoteAddress||"?")+":"+share.id)) return send(res,429,sharePasswordPage("Too many password tries. Wait five minutes.",token),"text/html; charset=utf-8");
        const chunks=[];let size=0;for await(const c of req){size+=c.length;if(size>8192)return json(res,413,{ok:false,error:"Too large."});chunks.push(c)}
        const body=Buffer.concat(chunks).toString("utf8");
        let password=""; try{password=JSON.parse(body).password||""}catch{password=new URLSearchParams(body).get("password")||""}
        if(!share.passwordHash){res.writeHead(303,{location:"/share/"+token});return res.end()}
        const a=Buffer.from(hashPin(password,share.passwordSalt),"hex"),b=Buffer.from(share.passwordHash,"hex");
        if(a.length!==b.length||!crypto.timingSafeEqual(a,b)){entryActivity(req,"share_password_failed",h,"Share password failed","Wrong share password tried. No document title or content shown.");return send(res,401,sharePasswordPage("Wrong password. Check it with the sender.",token),"text/html; charset=utf-8");}
        startShareSession(req,res,share);
        const cookie=res.getHeader("set-cookie");
        res.writeHead(303,{location:"/share/"+token,...(cookie?{"set-cookie":cookie}:{})});
        return res.end();
      }
      if(req.method!=="GET") return json(res,405,{ok:false,error:"Method not allowed."});
      if(!shareAuthed(req,share)){
        if(action==="view") return send(res,401,sharePasswordPage(null,token),"text/html; charset=utf-8");
        return json(res,401,{ok:false,error:"Share password required before download or print."});
      }
      if(action==="print"){entryActivity(req,"share_print",h,"Shared print view opened","Recipient opened sealed print view through share link.");return send(res,200,printHtml(h),"text/html; charset=utf-8");}
      if(action==="download"){
        entryActivity(req,"share_download",h,"Shared original downloaded","Recipient downloaded exact original through share link.");
        if(h.storedFile&&/^[A-Za-z0-9 _.-]+$/.test(h.storedFile)){
          const fp=path.join(FILES_DIR,path.basename(h.storedFile));
          if(fs.existsSync(fp)){
            const name=safeFileName(h.fileName||h.title,h.byteHash||h.strong||"vault",h.ext||"txt");
            res.writeHead(200,{"content-type":h.mime||"application/octet-stream","content-disposition":`attachment; filename="${name}"`,"x-content-type-options":"nosniff","referrer-policy":"no-referrer","cache-control":"no-store"});
            return res.end(fs.readFileSync(fp));
          }
        }
        const name=safeName(h.title,h.strong||h.fingerprint||"vault");
        res.writeHead(200,{"content-type":"text/plain; charset=utf-8","content-disposition":`attachment; filename="${name}"`,"x-content-type-options":"nosniff","referrer-policy":"no-referrer","cache-control":"no-store"});
        return res.end(h.text||"");
      }
      share.views+=1; persistShares();
      entryActivity(req,"share_viewed",h,"Share link viewed","Recipient viewed shared document. Total views "+share.views+".");
      return send(res,200,shareViewPage(h,share,token),"text/html; charset=utf-8");
    }
    if (req.method === "POST" && url.pathname === "/api/file") return await handleFile(req, res);
    if (req.method === "POST" && url.pathname === "/api/upload") return await handleUpload(req, res);
    return json(res, 404, { ok: false, error: "Not found." });
  } catch {
    return json(res, 500, { ok: false, error: "Vault error. Try again." });
  }
});
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(PORT, () => console.log("report-vault listening on", PORT));
}
export { server };
