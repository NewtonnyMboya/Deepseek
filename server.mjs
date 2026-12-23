import http from "node:http";
import { timingSafeEqual, createHash } from "node:crypto";
const PORT=Number(process.env.PORT||8787), API_KEY=process.env.DEEPSEEK_API_KEY||"", TOKEN=process.env.GATEWAY_TOKEN||"";
const MODEL=process.env.DEEPSEEK_MODEL||"deepseek-flash", BASE=(process.env.DEEPSEEK_BASE_URL||"https://api.deepseek.com").replace(/\/$/,"");
const MAX_BODY=256*1024, WINDOW=60000, LIMIT=Number(process.env.RATE_LIMIT_PER_MINUTE||20), buckets=new Map();
function equal(a,b){const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y)}
function send(r,s,o){r.writeHead(s,{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff"});r.end(JSON.stringify(o))}
function allowed(k){const n=Date.now(),v=buckets.get(k);if(!v||n-v.start>=WINDOW){buckets.set(k,{start:n,count:1});return true}if(v.count>=LIMIT)return false;v.count++;return true}
async function body(req){let n=0,c=[];for await(const x of req){n+=x.length;if(n>MAX_BODY)throw Object.assign(Error("Request too large"),{status:413});c.push(x)}try{return JSON.parse(Buffer.concat(c).toString())}catch{throw Object.assign(Error("Invalid JSON"),{status:400})}}
http.createServer(async(req,res)=>{
 if(req.method==="GET"&&req.url==="/health")return send(res,200,{status:"ok",provider:"deepseek",model:MODEL,configured:Boolean(API_KEY&&TOKEN)});
 if(req.method!=="POST"||req.url!=="/v1/review")return send(res,404,{error:"not_found"});
 if(!API_KEY||!TOKEN)return send(res,503,{error:"gateway_not_configured"});
 const a=req.headers.authorization||"";if(!a.startsWith("Bearer ")||!equal(a.slice(7),TOKEN))return send(res,401,{error:"unauthorized"});
 const key=createHash("sha256").update(a).digest("hex").slice(0,24);if(!allowed(key))return send(res,429,{error:"rate_limited"});
 if(!String(req.headers["content-type"]||"").includes("application/json"))return send(res,415,{error:"content_type_must_be_json"});
 try{
  const i=await body(req);if(typeof i.task!=="string"||i.task.trim().length<10||i.task.length>80000)return send(res,400,{error:"invalid_task_length"});
  const artifact=typeof i.artifact==="string"?i.artifact:"";if(artifact.length>160000)return send(res,400,{error:"artifact_too_large"});
  const up=await fetch(BASE+"/chat/completions",{method:"POST",headers:{authorization:"Bearer "+API_KEY,"content-type":"application/json"},signal:AbortSignal.timeout(90000),body:JSON.stringify({model:MODEL,thinking:{type:"enabled"},reasoning_effort:"high",safety_check:{level:"high"},stream:false,messages:[{role:"system",content:"You are an independent engineering reviewer. Do not execute tools or claim tests were run. Identify assumptions, correctness defects, security risks, missing tests and evidence required. Give severity and concrete remediation. State uncertainty."},{role:"user",content:"Review task:\n"+i.task+"\n\nArtifact:\n"+artifact}]})});
  if(!up.ok)return send(res,up.status===429?503:502,{error:"upstream_failure",upstream_status:up.status});
  const data=await up.json(),review=data?.choices?.[0]?.message?.content;if(typeof review!=="string"||!review.trim())return send(res,502,{error:"invalid_upstream_response"});
  return send(res,200,{provider:"deepseek",model:data.model||MODEL,review,usage:data.usage||null});
 }catch(e){return send(res,e.status||502,{error:e.status?e.message:"gateway_request_failed"})}
}).listen(PORT,"127.0.0.1",()=>process.stdout.write("AI engineering gateway listening on 127.0.0.1:"+PORT+"\n"));
