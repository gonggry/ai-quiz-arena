'use strict';

// 依据题目要求的操作估计耗时，不读取答案，也不要求题库预填难度。
const VERSION = 'workload-v1';
const LABELS = { recall:'常识与概念', reasoning:'策略与应用判断', lookup:'具体资料查找', locate:'多步检索与文献定位' };
const BASE = { recall:5, reasoning:11, lookup:24, locate:36 };
const FLOOR = { recall:2.5, reasoning:4.5, lookup:9, locate:14 };
const clean = v => String(v || '').normalize('NFKC').replace(/<[^>]*>/g,'').replace(/\s+/g,' ').trim();

function seededRandom(seed) {
  let n=2166136261;
  for(const c of String(seed)) n=Math.imul(n^c.charCodeAt(0),16777619);
  return () => {n+=0x6D2B79F5;let t=n;t=Math.imul(t^t>>>15,t|1);t^=t+Math.imul(t^t>>>7,t|61);return ((t^t>>>14)>>>0)/4294967296;};
}

function analyzeWorkload(q) {
  const s=clean(q.stem || q.question), reasons=[];
  const source=/https?:\/\/|www\.|网站|网页|官网|数据库|知网|CNKI|维普|万方|图书馆|平台|统计局|药监局|卫健委|一席|LeapSpace|OpenML|Github|MIT Theses|OALib|PubScholar|PubMed|剑桥|牛津|Science Online|SIAM|ASME|中华古籍|共产党员网|爱学术|数字报|知数|微信|行政法规库|规章库|知识库|专利商标局|USPTO|国家知识产权局|MOOC|课程|研招网|院校库|云展网/i.test(s);
  const target=/[《“"][^》”"\n]{3,}[》”"]|20\d{2}年|申请号|批准文号|注册证|题名为|名为|标题包含|编号/.test(s);
  const action=/检索|搜索|查询|查找|查阅|找到|访问|打开|进入|登录|登陆|下载|定位|查证|筛选/.test(s);
  const procedure=/相当于|应(?:该|当)?(?:如何|怎样|采取|选择|使用)|怎么(?:做|操作)|如何(?:操作|使用|检索|获取|判断|做到|确保|开展)|哪个(?:板块|功能)|哪种(?:方式|方法|操作)|功能.{0,12}(?:无法|可以|能够|包括)|权限|高效率|检索式|表达式|逻辑运算|布尔|其他检索条件|一样多|检索点选择|检索词输入|有可能漏检|site[:：]|filetype|intitle|intext|搜索可以设定|可以限定|可以选择百度|支持.{0,20}(?:检索|搜索)|(?:包括|提供).{0,20}(?:检索|搜索).{0,10}(?:方式|功能)|(?:下列|以下|关于).{0,30}(?:功能|方式|方法|操作|检索).{0,20}(?:正确|错误|不包括|不包含|不属于|不支持)/i.test(s);
  const fact=/共(?:有)?\s*(?:多少|几|[（(])|最接近|数量|篇数|个数|总数|被引|发文最多|最早|最多|最少|更新日期|DOI|H指数|学科专业|指导(?:老师|教师)|作者(?:包括|是|为)|主编|出版(?:年|社|时间)|登记编号|证号|本位码|注册地址|负责人|许可协议|Releases|标题(?:是|为)|题目是|尺寸|视频时间|时长|多少次|约为多少|发布了|什么时候|起始于|什么专利|关键词(?:有|包括|是)|文献类型标识|超过.{0,8}篇|接近\d+条|有\d+所|热度最高|第[一二三四五六七八九十百\d]+(?:集|期).{0,12}(?:介绍|标题|讲)|哪一年/i.test(s);
  const explicitLookup=/(?:检索|查询|查找).{0,18}可知|名单查询|请.{0,12}(?:检索|查找|查询|访问|登录)|(?:检索|查询|查找).{0,30}(?:题名为|篇名为|名为|标题包含|编号为|申请号|批准文号|国妆特字|国药准字|关键词(?:包含|含)|论文号)/.test(s);
  const content=/网页中.{0,6}(?:内容|栏目)|栏目下|详情页面|教学部门|第[一二三四五六七八九十百\d]+(?:集|期)|数据数量|收录.{0,20}(?:多少|数量|几|最接近)|课程.{0,12}(?:最多|时长|时间)|在线格式|没有列出|文档.{0,6}介绍|提供的出版物|位于.{0,12}(?:省|市)|口试要求|相关特色资源|图标分类|资源可供选择|子类包括|收录范围内|一文收录在|其分类标签/.test(s);
  const ui=(/网页版|AI工具/.test(s)&&/侧边栏|首页|主对话框|对话框下方|界面|入口|模板类别|分辨率|风格类型|哪个选项|页数或篇幅|下拉|左侧|点击|镜头分类/.test(s)) || source&&/页面.{0,15}下拉|设置界面|设置.{0,15}上限|上传的文件右侧|选择Last|订阅过程中|(?:RSS|Create.alert).{0,30}(?:条目数|频率|上限|地址)/i.test(s);
  const page=/页码(?:是|为|在)|位置的页码|正文第|PDF第|第[一二三四五六七八九十百\d]+页|正文.{0,12}页|PDF.{0,18}(?:多少|几|共).{0,5}页|第一卷第一页|前\d+秒|(?:视频.{0,10}|第)\d+分\d+秒|第[一二三四五六七八九十百\d]+章第\d+节|第[一二三四五六七八九十百\d]+章.{0,12}(?:摘要|关键词)|第[一二三四五六七八九十百\d]+条的内容/i.test(s);
  const document=/下载|PDF|全文|正文|影印|文献|论文|电子书|图书|视频|讲座|这本书/.test(s)||/[《][^》]+[》]/.test(s);
  const locate=(page&&document || /下载全文.{0,20}参考文献/.test(s))&&!/页码功能|如何.{0,8}页码|加页码/.test(s);
  const comparison=/(?:以下|下列).{0,8}(?:专利号|论文|文献).{0,10}(?:对应|相比|比较)|(?:数|次数|数量|篇数|文献).{0,5}最多|发文量最高|被引次数最高|筛选.{0,20}(?:统计|比较)|最高.{0,10}核心期刊/.test(s)&&!/每页|用户可设置|排序.{0,10}(?:能够|可以|合适|体现)/.test(s);
  const searchTask=explicitLookup || ui || (source||target)&&(fact||content)&&!procedure || target&&action&&!procedure || source&&comparison&&!procedure;
  let category=locate?'locate':searchTask?'lookup':procedure||/小[王张李陈明]|某(?:同学|学者|研究者)|为了|想要|想了解|场景|应该|策略|布尔|逻辑|公式|计算|函数|排序|筛选|检索词|判断|可信|可靠|评估|site:|filetype|(?:下列|以下).{0,15}(?:正确|错误)/.test(s)?'reasoning':'recall';
  if(searchTask&&(comparison||/下载.{0,20}(?:名称|全文)/.test(s)))category='locate';
  if(category==='locate')reasons.push(locate?'需在指定文档或音视频内定位':'需检索后比较多个结果');
  else if(category==='lookup')reasons.push(ui?'需查看指定工具的实际界面':'需获取指定来源的具体内容或数据');
  else reasons.push(category==='reasoning'?'需判断策略或应用步骤':'可凭概念与常识直接作答');
  const steps=[];
  if(category==='lookup'||category==='locate') {
    steps.push('进入来源');
    if(/登录|登陆|认证后|机构认证/.test(s))steps.push('登录');
    steps.push('查找目标');
    if(/筛选|限定|20\d{2}年.{0,10}20\d{2}年|核心期刊|结果中/.test(s))steps.push('筛选结果');
    if(document&&category==='locate')steps.push(/下载/.test(s)?'下载资料':'打开资料');
    if(locate)steps.push('文内定位');
    if(comparison)steps.push('比较或统计');
  } else steps.push(category==='reasoning'?'比较判断':'识别知识点');
  steps.push('选择并提交');
  const options=(q.options||[]).map(o=>clean(o.text));
  const chars=Array.from(s+options.join('')).length;
  const readingSeconds=Math.min(16,chars/32);
  const multiSeconds=q.type==='multi'?1.8+Math.max(0,options.length-4)*0.65:0;
  const extraSteps=Math.max(0,steps.length-(category==='locate'?5:category==='lookup'?3:2));
  const baseSeconds=BASE[category]+readingSeconds+multiSeconds+extraSteps*3;
  if(q.type==='multi')reasons.push('多选需逐项核对');
  if(chars>240)reasons.push('题干及选项阅读量较大');
  return {version:VERSION,category,label:LABELS[category],steps,reasons,characters:chars,
    readingSeconds:Math.round(readingSeconds*10)/10,baseSeconds:Math.round(baseSeconds*10)/10};
}

function generateOpponents(q,{seed,round=0,count=83,availableMs=60000}={}) {
  const workload=analyzeWorkload(q), external=['lookup','locate'].includes(workload.category);
  const opponents=Array.from({length:count},(_,i)=>{
    // 同一队在同张卷上保持速度习惯；每题仍有独立波动，避免所有队伍同步快慢。
    const team=seededRandom(seed+':team:'+i),rng=seededRandom(seed+':'+VERSION+':'+round+':'+q.id+':'+i);
    const speed=0.72+(team()+team())/2*0.62;
    const jitter=0.5+(rng()+rng()+rng())/3;
    const delay=external&&rng()<(workload.category==='locate'?0.23:0.15)?8+rng()*26:0;
    const ms=Math.round(Math.max(FLOOR[workload.category],workload.baseSeconds*speed*jitter+delay)*1000);
    // 不将超过本题时间的操作压缩到限时内；这些队伍不作答、不参与正确队伍排名。
    const answered=ms<=availableMs,correct=rng()<0.72&&answered;
    return {name:'模拟队伍'+(i+1),correct,ms,answered};
  });
  const times=opponents.filter(o=>o.answered).map(o=>o.ms).sort((a,b)=>a-b);
  const summary={count,answered:times.length,timedOut:count-times.length,availableMs,
    medianMs:times.length?times[Math.floor(times.length/2)]:null,minMs:times[0]??null,maxMs:times.at(-1)??null};
  return {workload,opponents,summary};
}

module.exports={VERSION,analyzeWorkload,generateOpponents};
