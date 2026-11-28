/**
 * 时间线录音的全局标记：工作区重建面板会卸载 TimelineEditor（并取消录音），
 * 因此重建前需要知道当前是否有录音会话在进行。
 */
let recording = false

export function setTimelineRecording(value: boolean): void {
  recording = value
}

export function isTimelineRecording(): boolean {
  return recording
}
