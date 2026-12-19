'use strict';
const fs=require('node:fs'),path=require('node:path'),{randomBytes}=require('node:crypto');
const data=path.join(__dirname,'.preview-data');
function writeNew(file,value){
  fs.mkdirSync(data,{recursive:true});
  const target=path.join(data,file);
  if(!fs.existsSync(target))fs.writeFileSync(target,JSON.stringify(value,null,2),{flag:'wx'});
}
function createItems(){
  const items=[];
  for(let i=0;i<30;i++){
    const total=64+i, reserved=12+i%5, goal=total-reserved;
    function add(type,stem,texts,letters,why){
      const options=texts.map((text,k)=>({key:'ABCD'[k],text:String(text)}));
      items.push({id:'arena-'+type+'-'+i,type,stem,options,answer:letters.split(''),
        module:'shared',enabled:true,analysis:why,aiRelated:true,sourceName:'独立编写的流程演示',knowledgePoint:'数据集划分'});
    }
    const offset=(i+1)%4;
    add('single','演示组 '+(i+1)+' 共有 '+total+' 条蓝莓照片记录，留出 '+reserved+' 条测试，其余训练。训练集有多少条？',
      Array.from({length:4},(_,j)=>goal+j-offset),'ABCD'[offset],'总量减去测试量为 '+goal+'。');
    add('multi','训练日志 '+(i+1)+' 记录了 '+total+' 张树叶样本，准确识别 '+goal+' 张。哪些说法正确？',
      ['样本总数为 '+total,'错误数为 '+reserved,'全部正确','只识别对了 1 张'],'AB','错误数为样本总数减正确数。');
    add('judge','风车图像批次 '+(i+1)+' 共 '+total+' 张，若删去 '+reserved+' 张，则保留 '+(goal+i%2)+' 张。',
      ['正确','错误'],i%2?'B':'A','保留数为 '+goal+'。');
  }
  return items;
}
if(require.main===module){
  const account=id=>({account:id,password:randomBytes(18).toString('hex')});
  const teams=['青松队','白桦队'].map((name,i)=>({
    id:'t'+(i+1),name,code:'LAB-'+i,school:'演示学校',track:'练习组',
    members:['01','02','03'].map(seat=>({...account('seat-'+i+'-'+seat),seat,name:name+seat,phone:'DEMO-'+i+'-'+seat})),
    teamAccount:account('team-'+i),host:account('host-'+i)
  }));
  writeNew('accounts.json',{superHost:account('host'),teams});
  writeNew('questions.json',{version:1,authority:'local',aiScope:'all',source:'流程演示',items:createItems()});
  Object.assign(process.env,{RACE_OFFLINE:'1',RACE_PREVIEW:'1',RACE_HOST:'127.0.0.1',RACE_DATA_DIR:data,PORT:process.env.PORT||'5186'});
  console.log('Open http://127.0.0.1:'+process.env.PORT+'/preview');
  require('./server.js');
}
module.exports={createItems};
