/**
 * [INPUT]: 原生播放器进度、词卡开关、study 的时间轴和队列。
 * [OUTPUT]: listeningSession 约束循环、跟读、查词自动暂停与关闭后 300ms 防抖续播、定时停止和队列续播。
 * [POS]: 仅由 MediaWorkspace 创建。切集清理句子状态，卸载取消延时播放。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {cleanup,effect,untracked} from "nsh";
import {activeEpisodeDetail,openEpisode,selectedEpisodeId,notify} from "./appStore";
import {editLine,finding,loopLine,pane,playhead,shadowMode,shadowTriggerSignal,sleepUntil,upNext} from "./study";
import type {TranscriptSegment} from "../types";

export function listeningSession(p:{
  lines:()=>TranscriptSegment[];paused:()=>boolean;toggle:()=>void;seek:(sec:number)=>void;
  card:()=>boolean;native:()=>boolean;stopReading:()=>void;
}){
  let resume="",last=-1,stopped=-1,waiting=false,disposed=false;
  let resumeTimer:ReturnType<typeof setTimeout>|undefined;
  const id=()=>activeEpisodeDetail()?.episode.id??"";
  function clearResumeTimer(){
    if(resumeTimer!==undefined){clearTimeout(resumeTimer);resumeTimer=undefined;}
  }
  function cancel(){clearResumeTimer();resume="";waiting=false;stopped=-1;}
  function reset(){
    cancel();last=-1;
    loopLine.set(null);shadowMode.set(false);finding.set(false);editLine.set(null);pane.set(null);
  }
  cleanup(()=>{disposed=true;reset();sleepUntil.set(0);});
  effect(()=>{
    const deadline=sleepUntil();
    if(!deadline)return;
    const timer=setTimeout(()=>{
      cancel();shadowMode.set(false);loopLine.set(null);
      if(!p.paused()&&p.native())p.toggle();
      p.stopReading();sleepUntil.set(0);notify("已定时停止播放");
    },Math.max(0,deadline-Date.now()));
    cleanup(()=>clearTimeout(timer));
  });
  effect(()=>{
    const open=p.card();
    untracked(()=>{
      clearResumeTimer();
      if(open){
        if(p.native()&&!p.paused()){p.toggle();resume=id();}
      }else if(resume){
        // 仿 SubCast useSubCard：延时 300ms 恢复播放，连续点查下一个单词时不闪播。
        const targetId=resume;
        resumeTimer=setTimeout(()=>{
          resumeTimer=undefined;
          if(disposed||p.card())return;
          const restart=resume===targetId && targetId===id() && p.paused() && p.native();
          resume="";
          if(restart)p.toggle();
        },300);
      }
    });
  });
  effect(()=>{if(!p.paused())waiting=false;});
  function progress(time:number,index:number){
    playhead.set(time);
    if(p.paused()||!p.native())return;
    const i=loopLine(),row=p.lines()[i??last];
    if(row && row.end>row.start && time>=row.end && time<row.end+2){
      if(i!==null){p.seek(row.start);return;}
      if(shadowMode()&&!waiting&&last!==stopped){
        stopped=last;
        last=-1;
        p.toggle();waiting=true;
        shadowTriggerSignal.set({
          idx: stopped,
          text: row.text,
          duration: Math.max(1, row.end - row.start),
          nonce: Date.now(),
        });
        return;
      }
    }
    if(index!==stopped&&index>=0)stopped=-1;
    last=index;
  }
  function jump(at:number){
    cancel();last=-1;
    const i=loopLine();
    if(i!==null&&at!==p.lines()[i]?.start)loopLine.set(null);
    p.seek(at);
  }
  async function play(item:string){
    reset();
    const resolved = (await openEpisode(item)) ?? item;
    if(disposed||selectedEpisodeId()!==resolved||id()!==resolved)return;
    upNext.set(upNext().filter(e=>e.id!==item && e.id!==resolved));
    if(p.paused())p.toggle();
  }
  function end(){
    if(disposed)return;
    const i=loopLine();
    if(i!==null&&p.lines()[i])return p.seek(p.lines()[i].start);
    if(upNext().length&&!shadowMode())void play(upNext()[0].id);
  }
  return {progress,play,end,jump,cancel,reset};
}
