"""Storyboard and frame rendering for the narrative edition."""

from bisect import bisect_right
from pathlib import Path
import time
from playwright.sync_api import sync_playwright

FPS = 12
PAGES=dict(orbit="02-三维图谱.html",profile="04-竖向剖面.html",history="01-年度演变.html",future="05-未来模拟.html",conj="03-避碰演示.html",home="index.html")
SHOTS=[
  ("near",0,15,"orbit","#stage","near"),
  ("wide",15,30,"orbit","#stage","wide"),
  ("layers",30,47,"profile",".profile-stage","profile"),
  ("history",47,67,"history",".history-panel.main-chart","history"),
  ("stock",67,89,"future",".sim-chart-panel","future"),
  ("payload",89,109,"future",".sim-chart-panel","future"),
  ("cross",109,118,"conj",".encounter-grid","conjunction"),
  ("iss",118,130,"conj",".encounter-grid","iss"),
  ("scale",130,146,"future",".sim-scale","scale"),
  ("window",146,157,"home",None,"window"),
  ("long",157,172,"orbit","#stage","wide"),
  ("back",172,181,"orbit","#stage","near"),
]
DURATION_SECONDS = SHOTS[-1][2]

CSS="""
body.cut-lock { overflow:hidden!important; background:#070e18; }
#cut { position:fixed; inset:0; width:100vw; height:100vh; max-width:none; z-index:50000; overflow:hidden;
 background:radial-gradient(ellipse at 66% 48%,#142638,#0b1522 52%,#070e18 100%); color:#edf3f9;
 font-family:"Microsoft YaHei UI","Microsoft YaHei",sans-serif; }
#cut:before { content:""; position:absolute; left:68px; right:68px; top:40px; height:1px; background:#3a536b66; }
#cut .film-title { position:absolute; top:72px; left:68px; margin:0; font-size:58px; line-height:1.16; letter-spacing:-.06em; font-weight:700; }
#cut-plot { position:absolute; left:68px; top:164px; width:1252px; height:727px; overflow:hidden; border:1px solid #304359; border-radius:16px; background:#0c1523; }
#cut-plot>.target { position:relative!important; inset:auto!important; width:100%!important; height:100%!important;
 margin:0!important; border:0!important; min-height:0!important; border-radius:0!important; }
#cut-side { position:absolute; left:1366px; top:187px; width:468px; bottom:195px; padding:15px 0 10px 6px; }
#cut-kicker { display:block; font-size:21px; color:#8caaaF; margin:0 0 22px; }
#cut-metric { display:block; font:700 73px/1.04 "Consolas","Microsoft YaHei UI",monospace; letter-spacing:-.066em; color:#a4e9e3; }
#cut-detail { display:block; margin:13px 0 24px; font-weight:660; font-size:28px; line-height:1.45; color:#e9f1f6; }
#cut-lines { display:grid; gap:0; margin-top:19px; }
#cut-lines div { border-top:1px solid #364b5e; padding:15px 0 15px; }
#cut-lines div b { display:block; color:#ffc68d; font-size:24px; font-weight:650; }
#cut-lines div span { color:#becddb; font-size:22px; display:block; margin-top:3px; line-height:1.5; }
#cut-foot { position:absolute; left:69px; right:69px; bottom:154px; color:#aec2d2; font-size:17px; line-height:1.4; }
#cut-caption { position:absolute; left:68px; right:68px; bottom:52px; min-height:81px; border-radius:9px;
 background:#071019e0; border:1px solid #3d556a; color:#f0f5fa; padding:12px 34px; text-align:center;
 display:grid; align-items:center; font-size:34px; line-height:1.44; white-space:pre-line; }
#cut-caption.empty { opacity:0; }
#cut-fade { position:absolute; inset:0; pointer-events:none; background:#070e18; opacity:0; z-index:5; }
#cut-particle { position:absolute; width:14px; height:14px; z-index:3; transform:translate(-50%,-50%);
 border-radius:50%; border:2px solid #e4fff7; background:#9eeade; box-shadow:0 0 16px #8ee9d8; pointer-events:none; }
#cut.near #cut-plot { left:610px; top:91px; width:1242px; height:800px; }
#cut.near .film-title { top:114px; font-size:68px; width:522px; }
#cut.near #cut-side { left:68px; top:258px; width:489px; padding-left:0; }
#cut.near #cut-metric { font-size:96px; }
#cut.near #cut-kicker { font-size:24px; }
#cut.near .near-scene-note { color:#bddce8; }
#cut.wide #cut-plot { width:1252px; }
#cut #stage-views,#cut #stage-actions,#cut .stage-bottom { display:none!important; }
#cut .stage { min-height:0!important; }
#cut.profile .target { display:flex; flex-direction:column; padding:19px; }
#cut.profile .stage-foot { display:none!important; }
#cut.profile .panel-head h2 { font-size:20px; }
#cut.history .target { padding:22px; }
#cut.history #year-chart { height:515px; }
#cut.history .panel-header h2 { font-size:21px; }
#cut.history .panel-header p,#cut.history .trend-chart figcaption { font-size:14px; }
#cut.history .history-timeline { margin-top:11px; }
#cut.future .target { padding:22px; }
#cut.future #sim-chart { height:452px; }
#cut.future .sim-zero-note { display:none; }
#cut.future .sim-legend,#cut.future .sim-group button { font-size:13px; }
#cut.conjunction .target,#cut.iss .target { display:grid; grid-template-columns:1fr 1fr; padding:13px; }
#cut.conjunction .demo-head h2,#cut.iss .demo-head h2 { font-size:21px; }
#cut #tn-plane { height:441px; }
#cut #distance-chart { height:376px; }
#cut .timing-control,#cut #sensitivity-note { display:none!important; }
#cut .metrics-row strong { font-size:43px; }
#cut.iss #cut-side { top:204px; }
#cut.scale .film-title { top:91px; }
#cut.scale #cut-plot { left:68px; top:408px; width:1784px; height:340px; }
#cut.scale #cut-side { left:70px; top:223px; width:1780px; bottom:auto; display:grid;
 grid-template-columns:510px 400px 1fr; column-gap:25px; }
#cut.scale #cut-kicker { grid-column:1; margin:0 0 6px; }
#cut.scale #cut-metric { grid-column:1; grid-row:2; font-size:62px; }
#cut.scale #cut-detail { grid-column:1; grid-row:3; margin-top:7px; }
#cut.scale #cut-lines { grid-column:2 / 4; grid-row:1 / 4; display:flex; gap:38px; margin:3px 0 0; }
#cut.scale #cut-lines div { border-top:0; border-left:1px solid #41586d; padding:8px 0 8px 25px; }
#cut.scale #cut-lines div b { font-size:42px; }
#cut.scale .sim-scale { padding:22px 26px!important; }
#cut.scale .sim-scale-canvas { height:176px; }
#cut.scale .sim-scale-caption { font-size:17px; }
#cut.scale .sim-scale-title { font-size:26px; }
#cut.scale .sim-scale-bridge { display:none; }
#cut.window #cut-plot { top:127px; width:1202px; height:750px; border:none; background:transparent; }
#cut.window .film-title { top:69px; }
#cut.window #cut-side { left:1320px; top:206px; width:520px; }
#cut.window #cut-metric { color:#fac090; }
#cut .glass-outer { position:absolute; width:596px; height:596px; left:198px; top:56px; border-radius:50%;
 border:19px solid #41536a; outline:2px solid #9eacb784; box-shadow:0 8px 80px #04080ccc,inset 0 0 82px #31465e;
 background:radial-gradient(ellipse at 33% 29%,#344d60 0,#162739 47%,#081420 90%); }
#cut .glass-outer:before { content:""; position:absolute; inset:19px; border-radius:50%; border:2px solid #576f86; }
#cut .glass-mark { position:absolute; left:63%; top:35%; width:8px; height:8px; background:#ffdfbd; border-radius:50%; box-shadow:0 0 33px #ffa564; }
#cut .glass-mark span { position:absolute; left:2px; top:2px; height:1px; background:#ffe1c5; transform-origin:left; }
#cut .glass-call { position:absolute; left:677px; top:253px; width:450px; padding-left:18px; border-left:1px solid #b98e76; color:#f5d2b6; font-size:27px; line-height:1.46; }
#cut .glass-note { position:absolute; bottom:36px; left:202px; color:#a3b6c8; font-size:19px; }
"""
MOUNT=r"""({sel,mode})=>{
 document.body.classList.add('cut-lock');
 const target=sel ? document.querySelector(sel) : null;
 if(sel && !target) throw new Error("No film target "+sel);
 const root=document.createElement('div');
 root.id='cut';root.className=mode;
 root.innerHTML='<h1 class="film-title" id="cut-title"></h1><div id="cut-plot"></div><aside id="cut-side"><span id="cut-kicker"></span><strong id="cut-metric"></strong><span id="cut-detail"></span><div id="cut-lines"></div></aside><p id="cut-foot"></p><div id="cut-caption"></div><div id="cut-fade"></div>';
 document.body.append(root);
 if(target){root.querySelector('#cut-plot').append(target);target.classList.add('target');}
 else root.querySelector('#cut-plot').innerHTML='<div class="glass-outer"><i class="glass-mark"><span style="width:31px;transform:rotate(17deg)"></span><span style="width:44px;transform:rotate(-38deg)"></span><span style="width:26px;transform:rotate(115deg)"></span></i></div><div class="glass-call">舷窗出现贯穿性裂纹</div><p class="glass-note">示意图 · 位置与尺寸未按比例</p>';
 window.dispatchEvent(new Event('resize'));
}"""
UPDATE=r"""(x)=>{
 for(const key of ['title','kicker','metric','detail','foot','caption']){
   const el=document.getElementById('cut-'+key); if(el.textContent!==x[key]) el.textContent=x[key];
 }
 const cap=document.getElementById('cut-caption'); cap.classList.toggle('empty', !x.caption);
 const line=document.getElementById('cut-lines');
 const wanted=JSON.stringify(x.lines);
 if(line.dataset.last!==wanted){
   line.replaceChildren(); line.dataset.last=wanted;
   for(const row of x.lines){
     const block=document.createElement('div'), name=document.createElement('b'), d=document.createElement('span');
     name.textContent=row[0]; d.textContent=row[1]; block.append(name,d); line.append(block);
   }
 }
 document.getElementById('cut-fade').style.opacity=x.fade;
 for(const [sel,val] of x.ranges) {
   const ele=document.querySelector(sel); if(ele && ele.value!==String(val)){
     ele.value=val; ele.dispatchEvent(new Event('input',{bubbles:true}));
   }
 }
 for(const sel of x.clicks) document.querySelector(sel)?.click();
 if(x.trace>=0){
   const events=[...window.CONJUNCTIONS.events].sort((a,b)=>a.missDistanceKm-b.missDistanceKm);
   const event=events.find(e=>String(e.noradId??e.norad)==='33687')||events[0];
   const canvas=document.getElementById('tn-plane'), r=canvas.getBoundingClientRect(), w=canvas.clientWidth, h=canvas.clientHeight;
   const extent=1.12*Math.max(20,...event.rtn.t.map((t,i)=>Math.max(Math.abs(t),Math.abs(event.rtn.n[i]))));
   const unit=Math.min(w-56,h-48)/(2*extent), idx=Math.round(x.trace*(event.rtn.t.length-1));
   let marker=document.getElementById('cut-particle');
   if(!marker){marker=document.createElement('i');marker.id='cut-particle';document.getElementById('cut').append(marker);}
   marker.style.left=r.left+(w+24)/2+event.rtn.t[idx]*unit+'px';
   marker.style.top=r.top+(h-12)/2-event.rtn.n[idx]*unit+'px';
 }
}"""
def card(title,kicker,n,detail,lines=(),foot=""):
    return dict(title=title,kicker=kicker,metric=n,detail=detail,lines=lines,foot=foot)

def get(shot,t,visible):
    if shot=="near":
        return card("有人住在这里","天宫","390 km","一次画面读数",( ("约 92 分钟","绕地球一圈"),)+((("汤洪波 · 武毅 · 朱杨柱","轮换后驻留乘组"),) if t>=8.65 else ()),
            "三维空间站模型 · 高度为项目轨道快照读数")
    if shot=="wide":
        return card("把镜头拉远","有轨道根数的目录","28,055","个编目物体",
                    (("61.7%","载荷占 17,317 个，含在轨已停用载荷"),) if t>=22.8 else (),
                    f"画面内 {visible} 个共时位置，按页面筛选绘制。右侧为项目目录总数。")
    if shot=="layers":
        if t<38.4:
            return card("按高度切开","100–400 km","240","枚编目碎片",
                    (("约 390 km","天宫贴着这一层的上沿"),),
                    "高度按近地点分层 · 横轴采用立方根刻度")
        if t<43:
            return card("紧挨着天宫头顶","400–600 km","13,426","个编目物体",
                    (("约 91%","这一层主要是载荷"),),"高度按近地点分层")
        return card("再往上，碎片多起来","600–900 km","6,198","枚编目碎片",
                    (("约 85%","碎片占这层物体的大多数"),),"高度按近地点分层")
    if shot=="history":
        if t<53:
            return card("六十九年怎么堆起来的","年度在轨存量","1957","从最早的年份往后看",
                (("柱形 / 折线","碎片 / 有效载荷"),),"GCAT 年度回算 · 新增入轨计入，再入扣除")
        if t<61:
            return card("两个明显的跳升","2007 年","3,611","枚碎片当年分离入轨",
                (("风云一号 C 碎裂","该年碎片增加的重要事件"),),"数字是当年分离入轨的碎片总数 · GCAT")
        return card("两个明显的跳升","2009 年","2,487","枚碎片当年分离入轨",
            (("铱星 33 与宇宙 2251","一次相撞带来成批碎片"),("约 89%","本项目的年注入估算中，碎裂占主要部分")),
            "年度数量与模型的来源占比分开读")
    if shot=="stock":
        if t<78:
            return card("照这组收支往后推三十年","维持现状 · 情景推演","+2%","近地碎片的存量变化",
                 (("9,983 → 10,181","2026 锚点到 2056 情景读数"),),"虚线为质量平衡模型外推")
        return card("把新增碎裂从假设里拿掉","不新增碎裂 · 情景推演","−68%","相比 2026 年的近地碎片存量",
             (("9,983 → 3,211","同一模型，改变新增碎裂假设"),),"2056 年的模型结果 · 近地轨道")
    if shot=="payload":
        if t<99.1:
            return card("再看天宫头顶那一层","400–600 km 载荷 · 维持现状","约 2 倍","这一层载荷的存量变化",
                         (("12,129 → 25,149","2026 到 2056 年的情景读数"),),"左图显示 <2,000 km 分类走势，右侧摘出 400–600 km 的读数")
        return card("要看新增载荷落在哪一层","改变载荷分布的敏感性试算","×1.00","仅把 400–600 km 载荷加倍",
                (("×2.00","全低轨载荷同比例加倍"),),"倍数是模型中的相对交会计数")
    if shot=="cross":
        return card("轨道上的距离，要用秒来体会","编目算例 · 天宫与碎片 33687","约 17 km","模型估计的最近接近距离",
                (("沿时间取最小值","左侧看相对路径，右侧看三维距离"),),"SGP4 算例 · 碎片根数龄约 125 小时，距离只读量级")
    if shot=="iss":
        return card("一次真的避让","国际空间站 · 2025 年 4 月 30 日","约 0.64 km","NASA 估算不机动时的最近距离",
                (("一次预先规划的机动","地面团队跟踪碎片后，协调调整轨道"),),"左侧是上一镜的天宫算例。右侧读数引自 NASA 空间站当天通告。")
    if shot=="scale":
        return card("把尺寸往小处拨","低轨常规编目覆盖","约 5–10 cm","地面监测的常规尺寸量级",
            (("约 150 万","1–10 cm"),("约 2.3 亿","1 mm–1 cm")) if t>=136.95 else (),
            "标尺为对数刻度 · 小碎片数量为 ESA MASTER-8 模型估计 · 空间站高度难以常规持续跟踪小于 10 cm 的碎片")
    if shot=="window":
        return card("一道裂纹","神舟二十号舷窗","不到 1 mm","初步判断的撞击碎片尺寸",
            (("2025 年 11 月 14 日","航天员换乘神舟二十一号返回"),) if t>=151.8 else (),
            "舷窗损伤与返回经过依据新华社及央视报道")
    if shot=="long":
        if t<164.5:
            return card("看得见，就有机会避让","近期运行","","","", "")
        return card("长期还要算一笔账","轨道环境的长期稳定性","","",
            (("旧碎片还会相撞","长期结果还受碰撞和清除的共同影响"),),
            "IADC 六模型长期对比 · 本片单箱推演用于比较情景")
    return card("再看一眼天宫","中国空间站","390 km","上面还有三个人",(),"")

def progression(t,pairs):
    for (x,a),(y,b) in zip(pairs,pairs[1:]):
        if t<=y:
            return round(a+(b-a)*max(0,t-x)/(y-x))
    return pairs[-1][1]

def states(shot,t):
    clicks=[];r=[];trace=-1
    if shot=="layers":
        clicks.append("[data-layer=L1]" if t<38.4 else "[data-layer=L2]" if t<43 else "[data-layer=L3]")
    if shot=="history":
        r=[("#history-year",progression(t,[(47,1957),(48,1957),(53,2007),(60.9,2007),(61.3,2009),(67,2009)]))]
    if shot=="stock":
        r=[("#sim-year-range",progression(t,[(67,2026),(69,2026),(76.8,2056),(89,2056)]))]
        clicks.append("#sim-scenario-group [data-scenario=trend]" if t<78 else "#sim-scenario-group [data-scenario=freeze]")
    if shot=="payload":
        r=[("#sim-year-range",progression(t,[(89,2026),(90,2026),(98,2056),(109,2056)]))]
    if shot=="cross": trace=round(max(0,min(1,(t-110)/6.9)),3)
    return r,clicks,trace

def render_frames(source: Path, work: Path, captions, *, browser_channel="chrome", samples=False) -> Path:
    """Render the narrative storyboard and burn the timed captions into the frames."""
    caption_starts = [caption[0] for caption in captions]

    def line_at(second):
        index = bisect_right(caption_starts, second) - 1
        return captions[index][2] if index >= 0 and second < captions[index][1] else ""

    out = work / ("samples" if samples else "frames")
    out.mkdir(parents=True, exist_ok=True)
    launch_options = {"args": ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"]}
    if browser_channel != "chromium":
        launch_options["channel"] = browser_channel
    with sync_playwright() as pw:
        browser = pw.chromium.launch(**launch_options)
        started=time.monotonic()
        for shot,start,end,page_key,selector,mode in SHOTS:
            page=browser.new_page(offline=True,viewport={"width":1920,"height":1080},device_scale_factor=1)
            errors=[]
            page.on("pageerror",lambda exc: errors.append(str(exc)))
            path = source / PAGES[page_key]
            page.goto(path.as_uri(),wait_until="load")
            visible="—"
            if page_key=="orbit":
                page.wait_for_function("document.getElementById('overview-debris').textContent.trim() !== '—'")
                visible=page.locator("#overview-debris").inner_text()
            if page_key=="future":
                page.locator("#sim-scenario-group button").first.wait_for(timeout=10000)
            if shot=="scale":
                page.locator("#sim-scale-chart").wait_for(timeout=10000)
            page.add_style_tag(content=CSS)
            page.evaluate(MOUNT,dict(sel=selector,mode=mode))
            page.evaluate("document.fonts.ready")
            page.wait_for_timeout(240)
            if shot in ("near","back"):
                page.evaluate("""() => {
                   const b=[...document.querySelectorAll('button')].find(x => x.textContent.trim()==='近景看模型');
                   if(!b)throw new Error('Station close view missing');
                   b.click();
                }""")
                page.wait_for_timeout(1150)
            if shot=="payload":
                page.evaluate("""() => {
                   document.querySelector('#sim-metric-group [data-metric=compare]').click();
                   document.querySelector('#sim-scenario-group [data-scenario=trend]').click();
                }""")
            if shot=="stock":
                page.evaluate("""() => {
                   document.querySelector('#sim-scenario-group [data-scenario=trend]').click();
                }""")
            # Movement is captured from the working visualization. Hold the image
            # through longer spoken beats so the viewer can read the values.
            rotates=shot in ("near","wide","back","long")
            box=page.locator("#cut-plot").bounding_box()
            x,y=box["x"]+box["width"]*.48,box["y"]+box["height"]*.53
            if rotates:
                page.mouse.move(x,y)
                page.mouse.down()
            frames=[int((start+(end-start)*.59)*FPS)] if samples else range(start*FPS,end*FPS)
            last_binary=None
            last=None
            last_clicks=()
            last_motion=-1
            for index in frames:
                t=index/FPS
                result=get(shot,t,visible)
                r,clicks,trace=states(shot,t)
                motion=round(min(1.0,max(0,(t-start-.6)/max(.1,(end-start)*.70)))*56) if rotates else -1
                result.update(caption=line_at(t),ranges=r,clicks=clicks,trace=trace,fade=max(0,1-t/.4,1-(DURATION_SECONDS-t)/.48) if not samples else 0)
                signature=str(result)+str(motion)
                if signature!=last or last_binary is None:
                    last=signature
                    only_new=clicks if last_clicks!=clicks else []
                    last_clicks=clicks
                    result["clicks"]=only_new
                    page.evaluate(UPDATE,result)
                    if motion!=last_motion and rotates:
                        last_motion=motion
                        extent=73 if shot=="wide" else 47 if shot=="long" else 30
                        page.mouse.move(x+extent*motion/56,y-11*motion/56)
                    last_binary=page.screenshot(type="jpeg",quality=88,caret="hide")
                name=f"{start:03d}-{shot}.jpg" if samples else f"{index:05d}.jpg"
                (out/name).write_bytes(last_binary)
            if rotates: page.mouse.up()
            page.close()
            if errors: raise RuntimeError(f"{shot}: {errors}")
            print(f"{start:03d}–{end:03d} {shot:<10} {time.monotonic()-started:.1f}s",flush=True)
        browser.close()
    return out
