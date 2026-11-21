/**
 * 画面に出さずに1行読む（ECS Exec の端末。SEC-108・SEC-028）。
 * readline の内部（_writeToOutput）には頼らず、公開の API（setRawMode と data イベント）で自前に読む。
 * 入力した文字は出力に一切書かない（プロンプトと最後の改行だけ）。
 */
export interface HiddenInput {
  isTTY?: boolean;
  setRawMode?(mode: boolean): unknown;
  setEncoding(encoding: BufferEncoding): unknown;
  on(event: 'data', listener: (chunk: string) => void): unknown;
  removeListener(event: 'data', listener: (chunk: string) => void): unknown;
  resume(): unknown;
  pause(): unknown;
}
export interface HiddenOutput {
  write(text: string): unknown;
}

/** 改行のあとにも文字が届いた（複数行の貼り付け）。残りは捨てず、1件ずつ入力させるために止める。 */
export class MultiLineInputError extends Error {
  constructor() {
    super('複数行が貼り付けられました。1件ずつ入力してください');
    this.name = 'MultiLineInputError';
  }
}

export function readHiddenLine(
  prompt: string,
  input: HiddenInput,
  output: HiddenOutput,
): Promise<string> {
  if (input.isTTY !== true || input.setRawMode === undefined) {
    return Promise.reject(
      new Error('パスワードは端末から入力してください（標準入力が端末ではありません）'),
    );
  }
  const setRaw = input.setRawMode.bind(input);
  return new Promise((resolve, reject) => {
    let buffer = '';
    // ESC で始まる並び（矢印キー・括弧つきの貼り付けの印 ESC[200~ など）は、入力に入れず読み飛ばす。
    let esc: 'none' | 'esc' | 'csi' | 'ss3' = 'none';
    let ended = false; // 改行を受けた。以降に文字があれば止める。
    const finish = (done: () => void): void => {
      input.removeListener('data', onData);
      setRaw(false);
      input.pause();
      output.write('\n');
      done();
    };
    function onData(chunk: string): void {
      // 貼り付けは複数の文字がまとめて届く。1文字ずつ処理する。
      for (const ch of chunk) {
        if (esc === 'esc') {
          esc = ch === '[' ? 'csi' : ch === 'O' ? 'ss3' : 'none';
          continue;
        }
        if (esc === 'csi') {
          if (ch >= '@' && ch <= '~') esc = 'none'; // 最後の文字
          continue;
        }
        if (esc === 'ss3') {
          esc = 'none';
          continue;
        }
        if (ch === '\x1b') {
          esc = 'esc';
          continue;
        }
        if (ended) {
          // 改行の直後の改行（CRLF）は無視。それ以外の文字は複数行の貼り付け。
          if (ch === '\n' || ch === '\r') continue;
          if (ch >= ' ') return finish(() => reject(new MultiLineInputError()));
          continue;
        }
        if (ch === '\r' || ch === '\n') {
          ended = true;
          continue;
        }
        if (ch === '\x03') return finish(() => reject(new Error('入力を中止しました')));
        if (ch === '\x04' && buffer === '') return finish(() => resolve(''));
        if (ch === '\x7f' || ch === '\b') buffer = [...buffer].slice(0, -1).join('');
        else if (ch >= ' ') buffer += ch; // 制御文字は入れない
      }
      if (ended) finish(() => resolve(buffer));
    }
    output.write(prompt);
    setRaw(true);
    input.setEncoding('utf8');
    input.resume();
    input.on('data', onData);
  });
}
