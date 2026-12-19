(function(root,factory){
  'use strict';
  if(typeof module==='object'&&module.exports)module.exports=factory();
  else root.QuestionBankImport=factory();
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  var TYPES={single:'single','单选':'single','单选题':'single',multi:'multi','多选':'multi','多选题':'multi',judge:'judge','判断':'judge','判断题':'judge'};
  var MODULES={relay:'relay','个人接力':'relay','接力':'relay',buzzer:'buzzer','团队抢答':'buzzer','抢答':'buzzer',ai:'ai','AI专项':'ai','AI':'ai',shared:'shared','通用':'shared','共用题库':'shared','全部环节':'shared'};
  function text(v){return String(v==null?'':v).trim();}
  function header(v){return text(v).replace(/\s/g,'');}
  function fingerprint(q){return text(q.stem||q.question).normalize('NFKC').replace(/\s/g,'').toLowerCase();}
  function isAIRelated(q){
    if(q.module==='ai')return true;
    var n=text(q.knowledgeModule).match(/(?:知识模块|模块)\s*0*(\d+)/);
    if(n&&Number(n[1])>=1&&Number(n[1])<=7)return true;
    return /人工智能|生成式|\bAI\b|AIGC|ChatGPT|DeepSeek|大语言模型|大模型|提示词|多模态|机器学习|深度学习|文心|讯飞星火|智谱|AMiner/i.test(text(q.knowledgePoint));
  }
  function parseAnswer(value,type,options){
    var s=text(value).toUpperCase(),a;
    if(type==='judge'&&/^(正确|错误|对|错|是|否|TRUE|FALSE|T|F|√|×|✓|✗)$/.test(s)){
      var yes=/^(正确|对|是|TRUE|T|√|✓)$/.test(s);
      var hit=options.find(function(o){return yes?/^(正确|对|是|TRUE|T|√|✓)$/i.test(o.text):/^(错误|错|否|FALSE|F|×|✗)$/i.test(o.text);});
      return hit?[hit.key]:[];
    }
    s=s.replace(/^[【\[(（]|[】\])）]$/g,'');
    a=s.split(/[,，、\s/|;；]+/).filter(Boolean);
    if(a.length===1&&/^[A-H]{2,}$/.test(a[0]))a=a[0].split('');
    return Array.from(new Set(a)).sort();
  }
  function parseSheets(sheets,meta){
    meta=meta||{};
    var items=[],errors=[],warnings=[],readSheets=[],ids=new Set();
    Object.keys(sheets).forEach(function(sheetName){
      var matrix=sheets[sheetName]||[],headAt=-1;
      if(matrix.length&& !Array.isArray(matrix[0])){
        var names=Object.keys(matrix[0]);matrix=[names].concat(matrix.map(function(r){return names.map(function(k){return r[k];});}));
      }
      for(var i=0;i<Math.min(matrix.length,25);i++){
        var hs=matrix[i].map(header);
        if(hs.some(function(h){return ['题干','题目','stem','question'].includes(h);})&&hs.some(function(h){return ['答案','正确答案','answer'].includes(h);})){headAt=i;break;}
      }
      if(headAt<0)return;
      readSheets.push(sheetName);
      var headers=matrix[headAt].map(header);
      var url='';
      for(var j=0;j<headAt;j++){var m=matrix[j].map(text).join(' ').match(/https?:\/\/[^\s；;，]+/);if(m)url=m[0];}
      matrix.slice(headAt+1).forEach(function(values,offset){
        var row=headAt+offset+2,r={};
        headers.forEach(function(h,i){if(h)r[h]=values[i];});
        function pick(){for(var k=0;k<arguments.length;k++){var v=text(r[arguments[k]]);if(v)return v;}return '';}
        var stem=pick('题干','题目','stem','question');if(!stem)return;
        var originalType=TYPES[pick('题型','题目类型','type')]||TYPES[sheetName],type=originalType;
        var id=pick('题目ID','题号','id')||'import-'+sheetName+'-'+row;
        var options=[],rawOptions={},notes=[];
        for(var k=0;k<8;k++){
          var key='ABCDEFGH'[k],raw=pick('选项'+key,key,'option'+key);if(!raw)continue;
          var cleaned=raw,at=cleaned.indexOf('⚠');
          if(at>=0){notes.push(cleaned.slice(at));cleaned=cleaned.slice(0,at).trim();}
          rawOptions[key]=raw;options.push({key:key,text:cleaned});
        }
        if(type==='judge'&&options.length===2){
          options.forEach(function(o){
            if(/^(正确|错误|对|错|是|否)$/.test(o.text))return;
            var m=o.text.match(/^(正确|错误|对|错|是|否)([\s\S]+)$/);
            if(m){notes.push(m[2]);o.text=m[1];}
          });
        }
        var rawAnswer=pick('正确答案','答案','answer');
        if(type==='judge'&&options.length>2){
          type='single';warnings.push({sheet:sheetName,row:row,id:id,kind:'type-correction',message:'判断题页中的选择题按实际选项改为单选'});
        }
        if(type==='judge'&&!options.length)options=[{key:'A',text:'正确'},{key:'B',text:'错误'}];
        var answer=parseAnswer(rawAnswer,type,options);
        var problem=!type?'缺少可识别题型':options.length<2?'有效选项不足两个':options.some(function(o){return !o.text;})?'选项为空':
          !answer.length?'答案为空或无法识别':answer.some(function(k){return !options.some(function(o){return o.key===k;});})?'答案超出选项范围':
          type!=='multi'&&answer.length!==1?'单选或判断题存在多个答案':ids.has(id)?'题目ID重复':'';
        if(problem){errors.push({sheet:sheetName,row:row,id:id,message:problem});return;}
        ids.add(id);
        if(notes.length)warnings.push({sheet:sheetName,row:row,id:id,kind:'option-cleanup',message:'采集提示或粘连文本移出选项，原文保留在来源记录'});
        var rawModule=pick('比赛环节','模块','module','所属模块');
        var module=rawModule?MODULES[rawModule]:'shared';
        if(!module){errors.push({sheet:sheetName,row:row,id:id,message:'比赛环节无效，请使用接力、抢答、AI专项或留空'});return;}
        var source=pick('题目来源','来源名称','sourceName');
        var sourceUrl=pick('来源链接','sourceUrl')||(/^https?:\/\//i.test(source)?source:url);
        var q={id:id,module:module,type:type,stem:stem,options:options,answer:answer,score:{single:2.5,multi:4,judge:1}[type],
          analysis:pick('解析','答案解析','analysis')||'答案内容：'+answer.map(function(k){return k+'：'+options.find(function(o){return o.key===k;}).text;}).join('\n'),
          knowledgeModule:pick('知识模块','knowledgeModule'),knowledgePoint:pick('考点','knowledgePoint'),
          sourceName:source||meta.fileName||'导入题库',sourceUrl:sourceUrl,verifiedAt:pick('核验日期','verifiedAt'),origin:pick('题目来源性质','origin')||'用户提供题库',
          sourcePaper:pick('来源试卷','sourcePaper'),collectedAt:pick('采集时间','collectedAt'),
          collectionNote:[pick('采集标注','collectionNote')].concat(notes).filter(Boolean).join('\n'),
          provenance:{workbook:meta.fileName||'',sheet:sheetName,row:row,originalType:originalType,rawAnswer:rawAnswer,rawAnswerText:pick('答案内容'),rawOptions:rawOptions}};
        var difficulty=pick('难度','difficulty');if(difficulty)q.difficulty=difficulty;
        q.aiRelated=isAIRelated(q);items.push(q);
      });
    });
    var grouped=new Map();items.forEach(function(q){var k=fingerprint(q);if(!grouped.has(k))grouped.set(k,[]);grouped.get(k).push(q.id);});
    var duplicateGroups=Array.from(grouped.values()).filter(function(ids){return ids.length>1;});
    return {items:items,errors:errors,warnings:warnings,summary:{total:items.length,sheets:readSheets,
      byType:items.reduce(function(c,q){c[q.type]++;return c;},{single:0,multi:0,judge:0}),
      aiByType:items.filter(function(q){return q.aiRelated;}).reduce(function(c,q){c[q.type]++;return c;},{single:0,multi:0,judge:0}),
      duplicateStemGroups:duplicateGroups}};
  }
  return {parseSheets:parseSheets,isAIRelated:isAIRelated,fingerprint:fingerprint};
});
