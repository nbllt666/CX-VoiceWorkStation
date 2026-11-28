# 一次性补丁：把教程模板更新为「简谱 + 点选修复」后的版本
import pathlib

path = pathlib.Path(r"C:\CX-VoiceWorkStation\.trae\documents\test_reports\tutorial_20261128\build\template.html")
html = path.read_text(encoding="utf-8")

pairs = [
    # 统计数字
    ('共 <b>26 张实拍界面图</b>', '共 <b>28 张实拍界面图</b>'),
    # 第二章表格：谱面职责
    ('<tr><td>谱面</td><td>五线谱总谱编辑</td><td>新建/载入草稿、点拍位插音符、拖音符、改时值、填歌词、缩放</td></tr>',
     '<tr><td>谱面</td><td>五线谱 / 简谱双视图编辑</td><td>新建/载入草稿、点音符选中、点空白按拍位插入、拖音符、改时值、填歌词、切简谱、缩放</td></tr>'),
    # STEP3 点选说明
    ('<p>点一下谱面上第 1 拍的位置（靠近行首、有音符的那一拍），该音符被选中：检查器出现 <strong>音高 / 拍数 / 歌词</strong> 三个输入框和「删除音符」按钮。</p>',
     '<p>直接点谱面上的<strong>音符图形位置</strong>即可选中它（命中按 VexFlow 排版后的真实位置判定，不再受拍位线性映射影响）：检查器出现 <strong>音高 / 拍数 / 歌词</strong> 三个输入框和「删除音符」按钮。</p>'),
    # STEP4 占位音符提示
    ('<div class="note warn"><span class="label">注意</span>空草稿的第一个音符是<strong>占位音符</strong>：第一次插入会把它替换掉。如果插入后检查器暂时空白，点一下刚插入的音符即可选中并编辑。</div>',
     '<div class="note warn"><span class="label">注意</span>空草稿的第一个音符是<strong>占位音符</strong>：第一次插入会把它替换掉，选中焦点会自动落到新音符上，检查器里可以直接改音高与歌词。</div>'),
    # STEP6 音色说明
    ('<li><strong>音色</strong>：GM 128 音色分组（推荐贝斯类 32–47，低音会落在低音谱表上）；</li>',
     '<li><strong>音色</strong>：GM 128 音色分组；谱号按实际音高自动选择，低音区和弦会自动切到低音谱号并撑开行高；</li>'),
    # 图 8 说明
    ('<figcaption>图 8　原声贝斯（GM 32）+ 柱式和弦节奏型：伴奏写在低音谱表上</figcaption>',
     '<figcaption>图 8　钢琴（GM 0）+ 柱式和弦：低音区和弦自动使用低音谱号，完整显示在谱行内</figcaption>'),
    # 提交合成改为 STEP 13
    ('<div class="step-head"><span class="step-no">STEP 12</span><span class="step-title">提交合成（把草稿唱出来）</span></div>',
     '<div class="step-head"><span class="step-no">STEP 13</span><span class="step-title">提交合成（把草稿唱出来）</span></div>'),
    # 图号后移（先换面板章节 14→16 起）
    ('{{IMG:14-panel-hide}}', '{{IMG:16-panel-hide}}'),
    ('图 14　关闭「检查器」', '图 16　关闭「检查器」'),
    ('{{IMG:15-panel-restore}}', '{{IMG:17-panel-restore}}'),
    ('图 15　再次点击开关', '图 17　再次点击开关'),
    ('{{IMG:16-last-panel-toast}}', '{{IMG:18-last-panel-toast}}'),
    ('图 16　只剩「谱面」时再点开关', '图 18　只剩「谱面」时再点开关'),
    ('{{IMG:17-reset-layout}}', '{{IMG:19-reset-layout}}'),
    ('图 17　重置布局后的默认五面板', '图 19　重置布局后的默认五面板'),
    ('{{IMG:18-reload-restore}}', '{{IMG:20-reload-restore}}'),
    ('图 18　刷新后：草稿 v12', '图 20　刷新后：草稿 v12'),
    ('{{IMG:19-page-cover}}', '{{IMG:21-page-cover}}'),
    ('图 19　翻唱页', '图 21　翻唱页'),
    ('{{IMG:20-page-duet}}', '{{IMG:22-page-duet}}'),
    ('图 20　合唱页', '图 22　合唱页'),
    ('{{IMG:21-page-voices}}', '{{IMG:23-page-voices}}'),
    ('图 21　音色库', '图 23　音色库'),
    ('{{IMG:22-page-library}}', '{{IMG:24-page-library}}'),
    ('图 22　歌曲库空态', '图 24　歌曲库空态'),
    ('{{IMG:23-page-models}}', '{{IMG:25-page-models}}'),
    ('图 23　模型页', '图 25　模型页'),
    ('{{IMG:24-page-protocol}}', '{{IMG:26-page-protocol}}'),
    ('图 24　协议控制台', '图 26　协议控制台'),
    ('{{IMG:25-page-settings}}', '{{IMG:27-page-settings}}'),
    ('图 25　设置页', '图 27　设置页'),
    ('{{IMG:26-command-palette}}', '{{IMG:28-command-palette}}'),
    ('图 26　命令面板', '图 28　命令面板'),
    # FAQ 7.4
    ('<h3>7.4 点击谱面音符却新增了一个音符</h3>\n    <p>谱面的命中判定按<strong>拍位</strong>而不是音符图形位置。点在音符所在拍位才会选中它；点在空白拍位会插入新音符。<strong>更稳的做法</strong>：插入后用检查器改属性，或直接点行首第 1 拍位置选中最靠前的音符。</p>',
     '<h3>7.4 点击音符没有选中，反而多了一个音符</h3>\n    <p>现在按音符的<strong>真实排版位置</strong>命中：点在音符头上是选中，点在空白拍位才是插入。如果仍觉得「点不准」，多半是点在了两个音符之间的空白处——把谱面缩放调到 110%–130% 再点，或切到简谱视图直接点数字。</p>'),
]

for old, new in pairs:
    if old not in html:
        raise SystemExit(f"未找到片段：{old[:70]}")
    html = html.replace(old, new)

# 插入简谱 STEP 12（放在草稿库 STEP 11 之后）
anchor = '<h2 id="ch4"><span class="no">04</span>面板与布局管理</h2>'
step12 = '''<div class="step">
      <div class="step-head"><span class="step-no">STEP 12</span><span class="step-title">切到简谱：用数字读写旋律</span></div>
      <p>谱面工具行最左侧是「<strong>五线谱 / 简谱</strong>」切换。简谱按小节分行：数字 1–7 是调内级数，数字上下的点表示高低八度，数字前的 <code>#</code> / <code>b</code> 表示升降，横线表示延长、下划线表示八分/十六分，歌词与和弦标记与五线谱一一对应。</p>
      <figure class="shot">
        <img src="{{IMG:14-jianpu}}" alt="简谱视图">
        <figcaption>图 14　简谱视图：级数、高低音点、时值线、歌词、和弦与伴奏数字行</figcaption>
      </figure>
      <ul>
        <li><strong>点数字</strong>：选中该音符，检查器里改音高 / 拍数 / 歌词；</li>
        <li><strong>点空白</strong>：按拍位插入，新音符沿用相邻音高，时值取工具行的「插入时值」；</li>
        <li><strong>左右拖动数字</strong>：改拍位；<strong>上下拖动</strong>：按八度改音高；</li>
        <li>打击乐在简谱里用「×」表示，具体鼓键看悬停提示或检查器。</li>
      </ul>
      <figure class="shot">
        <img src="{{IMG:15-jianpu-edit}}" alt="简谱编辑">
        <figcaption>图 15　简谱可编辑：点数字选中，拖动改拍位/八度</figcaption>
      </figure>
      <div class="note"><span class="label">同一份草稿</span>简谱与五线谱共用草稿和命令：在简谱里改完切回五线谱立即可见；视图选择会记在本地，刷新后保持。导出仍为 WAV / MIDI / MusicXML。</div>
    </div>

    '''
if anchor not in html:
    raise SystemExit("未找到第 4 章锚点")
html = html.replace(anchor, step12 + anchor, 1)

# 第八章：删除已修复的两条限制，补简谱限制
old_limits = '''      <li><strong>谱面命中按拍位</strong>：音符图形与拍位存在视觉偏移，点在音符头部可能被判定为「插入」；选中音符建议点其拍位，或用插入后自动选中的方式编辑。</li>
      <li><strong>低音区显示</strong>：钢琴等音色做自动编排会生成低音区和弦，在高音谱号下会落到谱行外、看起来「没有音符」；改用贝斯类音色（32–47，低音谱号）即可正常显示。</li>
'''
new_limits = '''      <li><strong>简谱的记谱范围</strong>：暂不支持附点、延音线、连音线与装饰音，复杂节奏以五线谱为准；简谱也不参与导出。</li>
      <li><strong>低音区</strong>：谱号会按实际音高自动切换、行高自动扩张，低音和弦不会再被裁掉；如果你希望和弦听感更靠近中音区，仍可在检查器/轨道里调整音高与音色。</li>
'''
if old_limits not in html:
    raise SystemExit("未找到限制条目")
html = html.replace(old_limits, new_limits)

html = html.replace('全部 26 张截图由 Playwright', '全部 28 张截图由 Playwright')

path.write_text(html, encoding="utf-8")
print("patched", len(pairs), "pairs; jianpu step inserted")
