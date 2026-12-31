(() => {
 for(const group of document.querySelectorAll('[data-topics]')){
  const panels=[...group.querySelectorAll('[data-topic]')], links=[...group.querySelectorAll('.topic-nav a')];
  const content=group.querySelector('.topic-content');
  group.classList.add('topics-ready');
  content.tabIndex=0;
  content.setAttribute('role','region');
  content.setAttribute('aria-label','Selected documentation topic');
  function select(){
   let hash;try{hash=decodeURIComponent(location.hash.slice(1));}catch{hash='';}
   const target=document.getElementById(hash==='codex-full'||hash==='codex-full-steps'?'codex':hash);
   const chosen=panels.find(p=>p===target||p.contains(target))||panels[0];
   for(const p of panels)p.hidden=p!==chosen;
   for(const a of links)a.setAttribute('aria-current',String(a.hash==='#'+chosen.id));
   if(target)for(let el=target;el&&el!==group;el=el.parentElement)if(el.tagName==='DETAILS')el.open=true;
   content.scrollTop=0;
   // Deep links scroll inside the reader; switching a category never moves the page.
   if(target&&target!==chosen&&chosen.contains(target))
    content.scrollTop=target.getBoundingClientRect().top-content.getBoundingClientRect().top;
  }
  group.addEventListener('click',event=>{
   const link=event.target.closest('a[href]');
   if(!link||event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
   const url=new URL(link.href,location.href);
   if(url.origin!==location.origin||url.pathname!==location.pathname||url.search!==location.search||!url.hash)return;
   let id;try{id=decodeURIComponent(url.hash.slice(1));}catch{return;}
   const target=document.getElementById(id);
   if(!panels.some(p=>p===target||p.contains(target)))return;
   event.preventDefault();
   if(location.hash!==url.hash)history.pushState(null,'',url.hash);
   select();
  });
  select();addEventListener('hashchange',select);addEventListener('popstate',select);
 }
 const motion=document.querySelector('#motion-toggle');
 const reduced=matchMedia('(prefers-reduced-motion: reduce)');
 let manual=false;try{manual=localStorage.getItem('steinwall-motion')==='reduced';}catch{}
 function sync(){const paused=manual||reduced.matches;document.documentElement.classList.toggle('motion-paused',paused);motion?.setAttribute('aria-pressed',String(paused));if(motion)motion.textContent=paused?'Motion reduced':'Reduce motion';document.dispatchEvent(new CustomEvent('motionchange',{detail:{paused}}));}
 motion?.addEventListener('click',()=>{manual=!manual;try{localStorage.setItem('steinwall-motion',manual?'reduced':'full');}catch{}sync();});reduced.addEventListener('change',sync);sync();
 const terminal=document.querySelector('#product-demo');if(!terminal)return;
 const examples=[
  ['Daily API budget: $25.00 / $25.00\nAgent requests another tool call.','[SteinWall] Daily budget reached.\nFurther actions are paused.','Review the report and choose your next step.\nSubscription plans warn by default.'],
  ['$ git push --force origin main','[SteinWall] Risky action blocked.\nClaude Code requests review for risky actions.','$ git log --oneline main...origin/main\nReview divergence before changing the remote.'],
  ['$ npm run build\nTS2307: Cannot find module ./config\nSame failure. Again.','[SteinWall] Repeated failure detected.\nInspect the import before another retry.','$ rg --files src\nsrc/config/index.ts\nA new hypothesis. Work continues.'],
  ['Usage window approaching its limit.','[SteinWall] Prepare a project handoff.\nGoal · done · open · next step','.steinwall/handoff.md\nNext session reads the working state.\nContinue without repeating completed work.']
 ];
 const output=document.querySelector('#session-output'),buttons=[...terminal.querySelectorAll('[data-example]')],play=document.querySelector('#session-play'),replay=document.querySelector('#session-replay');
 let scene=0,elapsed=0,last=0,raf=0,playing=false,visible=false,started=false;
 const paused=()=>reduced.matches||document.documentElement.classList.contains('motion-paused');
 function render(){output.replaceChildren();const count=elapsed<1800?1:elapsed<3600?2:3;examples[scene].slice(0,count).forEach((text,i)=>{const p=document.createElement('p');p.className=['issue','intervention','result'][i];p.textContent=text;output.append(p);});document.querySelector('#session-progress').textContent=`${Math.min(6,Math.floor(elapsed/1000))} / 6 sec · illustrative`;const label=playing?'Pause example':elapsed>=6000?'Play example':'Resume example';play.setAttribute('aria-label',label);play.title=label;play.dataset.playing=String(playing);play.setAttribute('aria-pressed',String(playing));}
 function frame(now){raf=0;if(!playing||!visible||document.hidden)return;if(last)elapsed+=Math.min(100,now-last);last=now;if(elapsed>=6000){elapsed=6000;playing=false;}render();if(playing)raf=requestAnimationFrame(frame);}
 function run(){cancelAnimationFrame(raf);last=0;elapsed=paused()?6000:0;playing=!paused();render();if(playing&&visible)raf=requestAnimationFrame(frame);}
 function choose(n){scene=n;buttons.forEach((b,i)=>{b.setAttribute('aria-selected',String(i===n));b.tabIndex=i===n?0:-1;});output.setAttribute('aria-labelledby','example-'+n);run();}
 buttons.forEach((b,i)=>{b.onclick=()=>choose(i);b.onkeydown=e=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(e.key)){e.preventDefault();const n=e.key==='Home'?0:e.key==='End'?3:(i+(e.key==='ArrowRight'?1:3))%4;buttons[n].focus();choose(n);}};});
 play.onclick=()=>{if(playing){playing=false;cancelAnimationFrame(raf);raf=0;last=0;render();}else if(elapsed>=6000){run();}else{playing=true;last=0;render();if(visible&&!document.hidden&&!raf)raf=requestAnimationFrame(frame);}};
 replay.onclick=run;
 new IntersectionObserver(es=>{visible=es[0].isIntersecting;last=0;if(visible&&!started){started=true;run();}else if(visible&&playing&&!raf)raf=requestAnimationFrame(frame);},{threshold:.4}).observe(terminal);
 document.addEventListener('visibilitychange',()=>{last=0;if(!document.hidden&&playing&&visible&&!raf)raf=requestAnimationFrame(frame);});
 document.addEventListener('motionchange',()=>{if(paused()){playing=false;cancelAnimationFrame(raf);raf=0;elapsed=6000;render();}});
 if(paused())elapsed=6000;render();
})();
