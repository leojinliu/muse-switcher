export function isSpaceNoise(title:string) {
  return /^show\s+in\s+library$/i.test(title.trim());
}

// Some task cards flatten the next occurrence into the title or schedule.
const clock = /(?:[01]?\d|2[0-3])[:：][0-5]\d(?:\s*[ap]m)?|(?:1[0-2]|0?[1-9])\s*[ap]m/i;
const date = /today|tomorrow|今天|明天|(?:\d{4}[-/])?\d{1,2}[-/]\d{1,2}|\d{1,2}月\d{1,2}日|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}/i;
const occurrence = `(?:(?:${date.source})[,，]?\\s*(?:at\\s+)?(?:上午|下午)?)?(?:${clock.source})`;
const separator = /[\s·|,，–—-]+/;
const suffix = new RegExp(`^(.+?)${separator.source}(?:(?:next run|下次运行|下次执行|at)[:：]?\\s*)?(${occurrence})$`, 'i');
const prefix = new RegExp(`^(${occurrence})${separator.source}(.+)$`, 'i');
const standalone = new RegExp(`^${occurrence}$`, 'i');

export function taskFields(title:string, schedule:string, nextRun:string) {
  const end = suffix.exec(title.trim());
  const start = end ? null : prefix.exec(title.trim());
  const time = end?.[2] || start?.[1];
  if (time) {
    title = (end?.[1] || start![2]).trim();
    nextRun ||= time;
  } else if (!nextRun) {
    const text = schedule.trim();
    nextRun = standalone.test(text) ? text : suffix.exec(text)?.[2] || '';
  }
  return {title,schedule,nextRun};
}

const museOrder = ['小咪头', '小小咪头', '咪头子', '阿哒哒', '阿哒'];
export function orderedAccounts<T extends {alias:string}>(accounts:T[]):T[] {
  const rank = (a:T) => {
    const i = museOrder.indexOf(a.alias.trim());
    return i < 0 ? museOrder.length : i;
  };
  return [...accounts].sort((a,b)=>rank(a)-rank(b));
}
