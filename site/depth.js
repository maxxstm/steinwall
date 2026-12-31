// A low-poly stone landscape: real perspective, independent of the hero matrix.
(() => {
 const canvas=document.querySelector('#depth-scene');
 if(!canvas)return;
 const ctx=canvas.getContext('2d',{alpha:false});if(!ctx)return;
 const reduced=matchMedia('(prefers-reduced-motion: reduce)');
 let width=0,height=0,time=0,last=0,raf=0,paused=reduced.matches,active=!document.querySelector('.hero');
 try{paused ||= localStorage.getItem('steinwall-motion')==='reduced';}catch{}
 function point(x,z){
  const y=90+Math.sin(x*.003+z*.002+time*.08)*95+Math.cos(z*.004-x*.002)*65;
  const scale=Math.max(width*.65,700)/(z+850);
  return [width/2+x*scale,height*.26+y*scale+(1500-z)*.19*scale];
 }
 function draw(){
  ctx.fillStyle='#050505';ctx.fillRect(0,0,width,height);
  const glow=ctx.createRadialGradient(width*.8,height*.55,0,width*.8,height*.55,width*.8);
  glow.addColorStop(0,'#29241d');glow.addColorStop(1,'#050505');ctx.fillStyle=glow;ctx.fillRect(0,0,width,height);
  const step=width<700?180:130;
  for(let z=2600;z>=-300;z-=step)for(let x=-2600;x<2600;x+=step){
   const pts=[point(x,z),point(x+step,z),point(x+step,z-step),point(x,z-step)];
   const shade=16+Math.round((Math.sin(x*.003+z*.002+time*.08)+1)*5);
   ctx.beginPath();pts.forEach(([px,py],i)=>i?ctx.lineTo(px,py):ctx.moveTo(px,py));ctx.closePath();
   ctx.fillStyle=`rgb(${shade+3},${shade+1},${shade})`;ctx.fill();
   ctx.strokeStyle=`rgba(199,179,153,${.035+(1-z/3000)*.075})`;ctx.lineWidth=.65;ctx.stroke();
  }
  const veil=ctx.createRadialGradient(width*.5,height*.46,width*.12,width*.5,height*.46,width*.65);
  veil.addColorStop(0,'#050505dc');veil.addColorStop(.6,'#05050565');veil.addColorStop(1,'#05050518');ctx.fillStyle=veil;ctx.fillRect(0,0,width,height);
 }
 function frame(now){raf=0;if(paused||document.hidden||!active)return;if(last&&now-last<40){raf=requestAnimationFrame(frame);return;}time+=last?Math.min((now-last)/1000,.1):0;last=now;draw();raf=requestAnimationFrame(frame);}
 function sync(){cancelAnimationFrame(raf);raf=0;last=0;draw();if(!paused&&!document.hidden&&active)raf=requestAnimationFrame(frame);}
 function resize(){width=canvas.clientWidth;height=canvas.clientHeight;const dpr=Math.min(devicePixelRatio||1,1.5);canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);ctx.setTransform(dpr,0,0,dpr,0,0);draw();}
 const hero=document.querySelector('.hero');if(hero)new IntersectionObserver(([entry])=>{active=entry.intersectionRatio<.8;sync();},{threshold:[0,.8]}).observe(hero);
 document.addEventListener('motionchange',e=>{paused=e.detail.paused;sync();});
 document.addEventListener('visibilitychange',sync);addEventListener('resize',resize,{passive:true});resize();sync();
})();
