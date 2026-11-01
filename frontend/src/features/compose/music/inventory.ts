/**
 * 音乐枚举清单（前端只读镜像）。
 *
 * 真源：contracts/music-inventory.schema.json + workstation/music/inventory.py。
 * 前端仅消费 GM 音色分组、节奏型与鼓键展示数据，不参与校验与写入。
 */
import type { AccompanimentTrack } from '@/api/types'

export interface InstrumentEntry {
  program: number
  name: string
}

export interface InstrumentGroup {
  id: string
  name: string
  /** [起始 program, 结束 program]（闭区间） */
  programRange: [number, number]
  instruments: InstrumentEntry[]
}

export interface StyleEntry {
  id: string
  name: string
  appliesTo: 'melodic' | 'percussion'
  description: string
}

export interface DrumKeyEntry {
  key: string
  midi: number
  name: string
}

function group(
  id: string,
  name: string,
  start: number,
  names: string[],
): InstrumentGroup {
  return {
    id,
    name,
    programRange: [start, start + names.length - 1],
    instruments: names.map((instrumentName, index) => ({
      program: start + index,
      name: instrumentName,
    })),
  }
}

export const INSTRUMENT_GROUPS: InstrumentGroup[] = [
  group('piano', '钢琴', 0, [
    '大钢琴', '亮音钢琴', '电三角钢琴', '酒吧钢琴', '电钢琴1', '电钢琴2', '羽管键琴', '击弦古钢琴',
  ]),
  group('chromatic_percussion', '色彩打击乐', 8, [
    '钢片琴', '钟琴', '八音盒', '颤音琴', '马林巴', '木琴', '管钟', '扬琴',
  ]),
  group('organ', '风琴', 16, [
    '拉杆风琴', '敲击风琴', '摇滚风琴', '教堂风琴', '簧风琴', '手风琴', '口琴', '探戈手风琴',
  ]),
  group('guitar', '吉他', 24, [
    '尼龙弦吉他', '钢弦吉他', '爵士电吉他', '清音电吉他', '闷音电吉他', '过载吉他', '失真吉他', '吉他泛音',
  ]),
  group('bass', '贝斯', 32, [
    '原声贝斯', '指弹电贝斯', '拨片电贝斯', '无品贝斯', '击勾弦贝斯1', '击勾弦贝斯2', '合成贝斯1', '合成贝斯2',
  ]),
  group('strings', '弦乐', 40, [
    '小提琴', '中提琴', '大提琴', '低音提琴', '震音弦乐', '拨奏弦乐', '竖琴', '定音鼓',
  ]),
  group('ensemble', '合奏', 48, [
    '弦乐合奏1', '弦乐合奏2', '合成弦乐1', '合成弦乐2', '人声啊', '人声哦', '合成人声', '管弦乐重音',
  ]),
  group('brass', '铜管', 56, [
    '小号', '长号', '大号', '弱音小号', '圆号', '铜管组', '合成铜管1', '合成铜管2',
  ]),
  group('reed', '簧片', 64, [
    '高音萨克斯', '中音萨克斯', '次中音萨克斯', '上低音萨克斯', '双簧管', '英国管', '巴松管', '单簧管',
  ]),
  group('pipe', '管乐', 72, [
    '短笛', '长笛', '竖笛', '排箫', '吹瓶', '尺八', '口哨', '陶笛',
  ]),
  group('synth_lead', '合成主音', 80, [
    '主音1（方波）', '主音2（锯齿波）', '主音3（汽笛风琴）', '主音4（吹管）', '主音5（查兰格）',
    '主音6（人声）', '主音7（五度）', '主音8（贝斯+主音）',
  ]),
  group('synth_pad', '合成铺底', 88, [
    '铺底1（新世纪）', '铺底2（温暖）', '铺底3（复音合成）', '铺底4（合唱）',
    '铺底5（弓弦）', '铺底6（金属）', '铺底7（光环）', '铺底8（扫频）',
  ]),
  group('synth_effects', '合成音效', 96, [
    '音效1（雨）', '音效2（音轨）', '音效3（水晶）', '音效4（氛围）',
    '音效5（明亮）', '音效6（精灵）', '音效7（回声）', '音效8（科幻）',
  ]),
  group('ethnic', '民族乐器', 104, [
    '西塔琴', '班卓琴', '三味线', '古筝', '卡林巴', '风笛', '小提琴（民谣）', '唢呐',
  ]),
  group('percussive', '打击乐器', 112, [
    '叮当铃', '阿哥哥铃', '钢鼓', '木鱼', '太鼓', '旋律桶鼓', '合成鼓', '反镲',
  ]),
  group('sound_effects', '音效', 120, [
    '吉他滑品噪音', '呼吸噪音', '海浪', '鸟鸣', '电话铃', '直升机', '掌声', '枪声',
  ]),
]

export const STYLES: StyleEntry[] = [
  { id: 'block_chords', name: '柱式和弦', appliesTo: 'melodic', description: '根音+三音+五音同时铺底' },
  { id: 'arpeggio', name: '八分分解', appliesTo: 'melodic', description: '和弦音按八分音符上行分解' },
  { id: 'root_eighth', name: '根音八分', appliesTo: 'melodic', description: '每八分音符重复和弦根音' },
  { id: 'rock_4beat', name: '鼓组四拍型', appliesTo: 'percussion', description: '底鼓/军鼓/闭镲四拍摇滚型' },
]

export const DRUM_KEYS: DrumKeyEntry[] = [
  { key: 'kick', midi: 36, name: '底鼓' },
  { key: 'snare', midi: 38, name: '军鼓' },
  { key: 'closed_hihat', midi: 42, name: '闭镲' },
  { key: 'open_hihat', midi: 46, name: '开镲' },
  { key: 'crash', midi: 49, name: '吊镲' },
  { key: 'ride', midi: 51, name: '叮叮镲' },
  { key: 'tom_high', midi: 50, name: '高音桶鼓' },
  { key: 'tom_mid', midi: 47, name: '中音桶鼓' },
  { key: 'tom_low', midi: 45, name: '低音桶鼓' },
  { key: 'clap', midi: 39, name: '拍手' },
]

export function findGroup(program: number): InstrumentGroup | undefined {
  return INSTRUMENT_GROUPS.find(
    (item) => program >= item.programRange[0] && program <= item.programRange[1],
  )
}

export function instrumentLabel(program: number): string {
  if (program === -1) return '打击乐'
  const entry = findGroup(program)?.instruments.find((item) => item.program === program)
  return entry ? `${entry.name}（GM ${program}）` : `GM ${program}`
}

export function stylesForProgram(program: number): StyleEntry[] {
  const target = program === -1 ? 'percussion' : 'melodic'
  return STYLES.filter((style) => style.appliesTo === target)
}

export function findStyle(id: string | undefined): StyleEntry | undefined {
  return STYLES.find((style) => style.id === id)
}

export function findDrumKey(key: string | undefined): DrumKeyEntry | undefined {
  if (!key) return undefined
  return DRUM_KEYS.find((entry) => entry.key === key || entry.name === key)
}

/** 轨道的展示标签：打击乐轨返回「打击乐」，其余返回音色名 */
export function trackInstrumentLabel(track: Pick<AccompanimentTrack, 'program'>): string {
  return track.program === -1 ? '打击乐' : instrumentLabel(track.program)
}
