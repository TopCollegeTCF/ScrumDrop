export const step=1/120, clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
export const deckHeight=4.5, deckLength=80, viewHeight=49, launchCost=300;

export function createFlight(seed,launch=true){
  function random(){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return seed/4294967296;
  }
  let nextColumn=80, landed=null, message='';
  let ceiling=viewHeight-7, bonus=0, segment=0, flash=0, time=0, penalty=false;
  const trail=[], rings=[];
  const ships=[105+random()*100];
  const launchSpeed=launch?33+Math.floor(random()*15):40;
  const plane={x:0,y:7,vx:launchSpeed,vy:launchSpeed*.26,pitch:.35,turn:0};
  extendRoute();
  function extendRoute(){
    while(ships[0]+deckLength<plane.x-80)ships.shift();
    while(ships.at(-1)<plane.x+180)ships.push(ships.at(-1)+deckLength+50+random()*145);
    while(rings.length && rings[0].x<plane.x-80)rings.shift();
    if(nextColumn>=plane.x+145)return;
    // На каждом участке выбираем одну случайную высоту.
    while(nextColumn<plane.x+145){
      const x=nextColumn;
      nextColumn+=10;
      const center=x<160 ? 36 : Math.max(19,plane.y*.65+13);
      const base=center-13+random()*10;
      const lane=x===80 ? 1 : Math.floor(random()*3);
      const heightRoll=base+lane*10;
      const floor=ships.some(start=>x>=start-4 && x<=start+deckLength) ? 16 : 6;
      if((lane===0 && random()<.25) || heightRoll<floor)continue;
      // Расширяем диапазон высот, сохраняя просвет над водой и палубой.
      const low=Math.max(floor,center-13);
      const bottom=Math.max(floor,center-20);
      const y=bottom+(heightRoll-low)/(center+17-low)*(center+23-bottom);
      const fork=random()<.30;
      if(!fork && random()<.25){
        rings.push({x,y,extra:100+Math.floor(random()*201)});
        continue;
      }
      const values=fork?[2,2,3]:[2,2,3,5];
      rings.push({x,y,fork,value:values[Math.floor(random()*values.length)]});
    }
    rings.sort((a,b)=>a.x-b.x);
   }
  function points(){return Math.floor(plane.x)+bonus}
  function advance(){
    const dt=step;
    const p=plane, speed=Math.hypot(p.vx,p.vy), path=Math.atan2(p.vy,p.vx);
    // Высоту после взлёта определяют скорость и импульсы от предметов.
    const target=p.x<71 ? .34 : -.14;
    p.turn+=((target-p.pitch)*8-p.turn*4)*dt;
    p.pitch+=p.turn*dt;
    const alpha=clamp(p.pitch-path,-.8,.8);
    // При большом угле атаки поток срывается: подъёмная сила падает, сопротивление растёт.
    const stall=clamp((Math.abs(alpha)-.29)/.42,0,1);
    const lift=.016*speed*speed*(.37+3.1*alpha)*(1-.74*stall);
    const drag=speed*speed*(.005+.022*alpha*alpha+.032*stall);
    p.vx+=(9*Math.cos(p.pitch)-drag*p.vx/speed-lift*p.vy/speed)*dt;
    p.vy+=(9*Math.sin(p.pitch)-drag*p.vy/speed+lift*p.vx/speed-9.81)*dt;
    p.vx=Math.max(3,p.vx);
    const oldX=p.x,oldY=p.y;
    p.x+=p.vx*dt;p.y+=p.vy*dt;time+=dt;flash=Math.max(0,flash-dt);
    extendRoute();
    for(const ring of rings){
      if(ring.x>p.x)break;
      if(ring.x<=oldX)continue;
      const crossing=oldY+(p.y-oldY)*(ring.x-oldX)/(p.x-oldX);
      if(Math.abs(crossing-ring.y)<=2.6){
        penalty=Boolean(ring.fork);
        if(penalty){
          bonus=Math.floor(points()/ring.value)-Math.floor(p.x);
          const slowdown=ring.value===3?30:20;
          p.vx*=1-slowdown/100;
          p.vy=clamp(p.vy*.28-19-4*ring.value,-39,-20);
          message='Штраф ÷'+ring.value+' · скорость −'+slowdown+'%';
        }else if(ring.extra){
          bonus+=ring.extra;
          p.vy=clamp(p.vy*.28+22,18,38);
          message='Золотой бонус · +'+ring.extra;
        }else{
          bonus+=Math.floor((ring.x-segment)*(ring.value-1));
          p.vy=clamp(p.vy*.28+16+3*ring.value,18,38);
          message='Кольцо ×'+ring.value+' · подъём!';
        }
        p.pitch=Math.atan2(p.vy,p.vx)*.48;
        p.turn=0;
        segment=ring.x;flash=.42;ring.collected=true;
      }
    }
    if(!trail.length || time-trail.at(-1).t>=.025){
      trail.push({x:p.x,y:p.y,t:time,color:flash>0?(penalty?'#ff727f':'#b8ff83'):'#e9ddff'});
      if(trail.length>22)trail.shift();
    }
    const follow=Math.max(viewHeight-7,p.y+viewHeight*.52+p.vy*.09);
    ceiling+=(follow-ceiling)*(1-Math.exp(-8*dt));
    const deckStart=ships.find(x=>x+deckLength>=oldX);
    const deckEnd=deckStart+deckLength;
    const contact=deckHeight+1;
    // Колёса могут зацепить край палубы при небольшом недолёте по высоте.
    const atEdge=oldX<deckStart && p.x>=deckStart && p.vy<=0 && p.y>=contact-1.5 && p.y<=contact;
    if(atEdge || (oldY>=contact && p.y<contact)){
      const x=atEdge ? deckStart : oldX+(p.x-oldX)*(oldY-contact)/(oldY-p.y);
      if(x>=deckStart && x<=deckEnd){
        p.x=x;p.y=contact;p.vx=p.vy=p.pitch=p.turn=0;
        landed=true;return;
      }
    }
    // При ударе о борт самолёт остаётся у кормы и падает в воду.
    if(p.x>=deckStart && p.x<=deckEnd && p.y<contact){
      p.x=deckStart-4;
      p.vx=3;p.vy=Math.min(-6,p.vy);
    }
    if(p.y<=1){p.y=1;landed=false}
  }
  return {
    plane,ships,rings,trail,launchSpeed,advance,points,
    get landed(){return landed},
    get effects(){return {ceiling,time,flash,penalty,message}}
  };
}

export function simulateFlight(seed){
  const flight=createFlight(seed);
  while(flight.landed===null)flight.advance();
  return flight.landed?flight.points():0;
}
