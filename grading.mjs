const numberPattern = /^(\d{1,3})\s*(?:번(?:\s*[.):：-])?|[.)：:])\s*(.*)$/u;
const decimal = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;
const weightPattern = /\s*[\[(]\s*(\d+(?:\.\d+)?)\s*점\s*[\])]\s*$/u;
function clean(text) {
  return String(text).normalize("NFKC").replace(/[−–]/g,"-").trim();
}
function numberValue(value) {
  const parts = clean(value).split("/");
  if (parts.length > 2 || parts.some(part => !decimal.test(part.trim()))) return null;
  const answer = Number(parts[0]) / (parts.length === 2 ? Number(parts[1]) : 1);
  return Number.isFinite(answer) ? answer : null;
}
function equalAnswer(a,b) {
  const left = numberValue(a), right = numberValue(b);
  if (left !== null && right !== null) return Math.abs(left - right) <= 1e-8 * Math.max(1,Math.abs(right));
  return clean(a).toLowerCase().replace(/\s+/g," ") === clean(b).toLowerCase().replace(/\s+/g," ");
}
export function parseKey(raw) {
  const rows = new Map();
  for (const [index,line] of raw.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const match = clean(line).match(numberPattern);
    if (!match || Number(match[1]) < 1) throw Error((index+1)+"번째 줄에 번호와 정답을 적어 주세요.");
    const id=String(Number(match[1])), weight=match[2].match(weightPattern);
    const expected=match[2].replace(weightPattern,"").trim(), max=weight ? Number(weight[1]) : 1;
    if (!expected || expected.length>200 || max<=0 || max>1000 || rows.has(id)) throw Error((index+1)+"번째 줄의 정답, 배점 또는 중복 번호를 확인해 주세요.");
    rows.set(id,{id,expected,max});
  }
  return rows;
}
function getArithmetic(body) {
  const match = body.match(/^([+-]?\d+(?:\.\d+)?)\s*([+\-xX×*÷/])\s*([+-]?\d+(?:\.\d+)?)\s*=\s*(.*?)\s*$/);
  if (!match) return null;
  const a=Number(match[1]),b=Number(match[3]);
  let result;
  switch(match[2]) {
    case "+": result=a+b; break;
    case "-": result=a-b; break;
    case "÷": case "/": result=a/b; break;
    default: result=a*b;
  }
  if (!Number.isFinite(result)) return null;
  return {answer:match[4],expected:String(Number(result.toPrecision(12)))};
}
function review(id, max, expected, answer, note) {
  return {id,max,expected,answer,earned:null,note};
}
function readGroups(lines) {
  const groups = new Map();
  let current;
  for (const line of lines) {
    const body = clean(line.text);
    if (!body) continue;
    const m = body.match(numberPattern);
    if (!m) {
      if (current) current.body += "\n"+body;
      continue;
    }
    const id = String(Number(m[1]));
    const duplicate = groups.has(id);
    current = {id,body:m[2],unclear:duplicate || (Number.isFinite(line.confidence) && line.confidence<55)};
    groups.set(id,current);
  }
  return groups;
}
export function gradeLocal(lines,key) {
  const groups=readGroups(lines);
  const ids=[...groups.keys()].sort((a,b)=>Number(a)-Number(b));
  return ids.map(id=>{
    const item=groups.get(id), ref=key.get(id);
    let max=ref?.max || 1, expected=ref?.expected || "", answer="";
    const printedWeight=item.body.split("\n")[0].match(weightPattern);
    if (printedWeight && !ref && Number(printedWeight[1])>0) max=Number(printedWeight[1]);
    const first=item.body.split("\n")[0].replace(weightPattern,"").trim();
    const calculation=getArithmetic(first);
    if (calculation) {
      answer=calculation.answer;
      expected=expected || calculation.expected;
      if (numberValue(answer)===null) return review(id,max,expected,answer,"계산식 오른쪽의 답을 확인해 주세요.");
    } else if (ref) {
      const explicit=item.body.match(/(?:^|\s)(?:내\s*답|학생\s*답|답안|답|answer)\s*[:：=]\s*([^\n]+)\s*$/iu);
      if (explicit) answer=explicit[1].replace(weightPattern,"").trim();
      else if (!item.body.includes("\n") && /^[\p{L}\d+./-]{1,30}$/u.test(first) && !/하세요|하시오|무엇|고르시오/u.test(first)) answer=first;
    }
    if (item.unclear) return review(id,max,expected,answer,"번호가 겹치거나 글자가 흐려요.");
    if (!expected || !answer) return review(id,max,expected,answer,"인식한 답을 수정하거나 사진 AI로 확인해 주세요.");
    return {id,max,expected,answer,earned:equalAnswer(answer,expected)?max:0,note:""};
  });
}
export function parseVision(response,key) {
  const raw=typeof response==="string" ? response : response?.message?.content;
  const json=Array.isArray(raw) ? raw.map(part=>part.text||"").join("") : raw;
  if(typeof json!=="string") throw Error("AI 응답을 읽지 못했어요. 다시 시도해 주세요.");
  const data=JSON.parse(json.trim().replace(/^~~~(?:json)?\s*|~~~$/gi,"").replace(/^\x60{3}(?:json)?\s*|\x60{3}$/gi,""));
  if(!Array.isArray(data.items) || data.items.length>200) throw Error("AI 채점 형식을 읽지 못했어요.");
  const ids=new Set();
  const items=data.items.map(it=>{
    const id=String(it.number??"").trim(), official=key.get(id);
    if (!id || id.length>16 || ids.has(id)) throw Error("AI가 읽은 문항 번호가 겹쳐요. 한 장씩 촬영해 주세요.");
    ids.add(id);
    const max=official?.max ?? it.max;
    const expected=official?.expected || String(it.expected??""),answer=String(it.answer??"");
    const note=String(it.note??"");
    if(typeof max!=="number" || !Number.isFinite(max) || max<=0 || max>1000) return review(id,official?.max || 1,expected,answer,"배점을 확인해 주세요.");
    if(it.uncertain!==false || typeof it.earned!=="number" || !Number.isFinite(it.earned) || it.earned<0 || it.earned>max || (!answer && !it.blank) || !expected) return review(id,max,expected,answer,note||"사진에서 확실히 읽을 수 없어요.");
    return {id,max,expected,answer:answer || "미응답",earned:it.earned,note};
  });
  return items;
}
export function missingKeyRows(rows,key) {
  const found = new Set(rows.map(row => row.id));
  return [...key.values()].filter(ref => !found.has(ref.id)).map(ref =>
    review(ref.id,ref.max,ref.expected,"","추가한 사진에서 이 번호를 찾지 못했어요.")
  );
}
export function totals(rows) {
  let possible=0,earned=0,pending=0,correct=0;
  for(const row of rows){
    if(row.earned===null){pending++;continue;}
    possible+=row.max;earned+=row.earned;if(row.earned===row.max) correct++;
  }
  return {earned,possible,pending,correct,percentage:possible?Math.round(earned/possible*100):null};
}
