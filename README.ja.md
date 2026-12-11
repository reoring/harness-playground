# Harness Playground

[English](README.md) | 日本語

Claude Code・Codex CLI・pi のようなコーディングエージェントの「ハーネス」がどう作られ、どう動いているかを学ぶための docker compose 環境です。本物のハーネスを、すべてのリクエストを記録する LLM ゲートウェイにつないで動かし、モデルの代わりに自分で答えることもできます。

- **ハーネス** (1 つのコンテナ、インターネットには出られない): Claude Code 2.1.341、Codex CLI 0.177.0、pi 1.9.1。テストが 1 本落ちる小さなデモのリポジトリで作業します。UI から (headless で) 実行するほか、自分のターミナルから対話的にも使えます (`docker compose exec harness claude`)
- **Playground UI** (http://localhost:3200) — 実験を 1 ステップずつ進めます。実行するコマンドライン (編集できる)、エージェントループのシーケンス図、LLM へのリクエストの中身 (システムプロンプト・ツール・会話) とモデルの答え、ハーネスの JSON 出力、リポジトリの変更が見られます。LLM 役は台本、**あなた** (「あなたがモデル」)、または鍵を入れれば本物の API。日本語と英語に対応 (右上の「日本語 / English」で切り替え)

![エージェントループ: 1 周 1 リクエスト、毎回会話の全部を送る](docs/screenshots/loop.ja.webp)

> [!WARNING]
> ローカルでの学習専用です。ハーネスのコンテナは `seccomp=unconfined` と `apparmor=unconfined` で動き (Codex の bubblewrap サンドボックスがユーザー名前空間を必要とするため)、ハーネスはその中で任意のコマンドを実行できます。このリポジトリの鍵はダミーです。本物の API キー (任意、`.env`) は playground のコンテナだけが持ち、中継したリクエストはすべて課金されます。compose は `127.0.0.1` でだけ待ち受けます。外部に公開しないでください。

## なぜ作ったか

「コーディングエージェント」の正体はループです。システムプロンプト・ツールの定義・これまでの会話の全部を LLM に送り、返ってきたツール呼び出しを実行し、結果を足して、ツール呼び出しのない答えが返るまで繰り返す。権限の確認、サンドボックス、フック、要約 (compaction)、セッション、サブエージェント、MCP、スキルは、どれもハーネスがこのループの周りに足しているものです。この playground では、それを本物で確かめられます:

- 1 周は 1 回の HTTP リクエスト。モデルは状態を持たないので、リクエストは毎回大きくなる
- 同じ「ファイルを読む」「ファイルを直す」が、ハーネスごとにまったく違う形になる (Read / exec_command + apply_patch / read)。結果の返し方も違う
- 拒否 (権限・サンドボックス・フック) は、モデルが読む tool_result にすぎない
- ハーネスはツールの定義を後から読み込み (MCP、ツール検索)、長い出力を切り詰め、コンテキストが埋まると会話を要約する。どれも自分で起こして、実際のプロンプトを読める
- 自分がモデルになって、ハーネスがその答えどおりに動くのを見られる
- 約 100 行のハーネス (`playground/server/mini.ts`) で、ループの芯だけを見られる

## 起動

```sh
docker compose up -d --build
```

初回のビルドで 3 つのハーネスを npm から取得します (Claude Code のネイティブバイナリは約 320 MB)。Docker Desktop for Mac (Apple silicon) で数分かかりました。2 回目以降は数秒で起動します。

| URL / コマンド | 用途 |
| --- | --- |
| http://localhost:3200 | Playground UI |
| `docker compose exec harness claude` | Claude Code を対話的に (デモのリポジトリで) |
| `docker compose exec harness codex` | Codex CLI を対話的に |
| `docker compose exec harness pi` | pi を対話的に |

同じ情報は playground のトップページ (「接続情報」) にもあります。ターミナルから送ったリクエストも HTTP トレースに流れます。ヘッダーの「LLM の応答」を「手動」にすると、ブラウザから答えられます。

本物の API に中継する場合 (「本物の API に中継」モード、任意):

```sh
cp .env.example .env    # ANTHROPIC_API_KEY と OPENAI_API_KEY の片方または両方を書く
docker compose up -d playground
```

停止とリセット:

```sh
docker compose down      # 次の up で全部が初期状態に戻る (ボリュームなし)
docker compose stop      # 止めるだけ (ハーネスのコンテナの状態は残る)
docker compose logs -f playground
```

UI の「ワークスペースとファイル」から、再起動せずにデモのリポジトリ・ハーネスの設定ファイル・セッションファイルを元に戻せます。

## 画面

| エージェントループ (シーケンス図、リクエストの大きさ) | あなたがモデル |
| --- | --- |
| ![ループ](docs/screenshots/loop.ja.webp) | ![あなたがモデル](docs/screenshots/you-are-the-model.ja.webp) |
| **システムプロンプト: ハーネスごとの置き場所** | **ツールの定義と結果** |
| ![システムプロンプト](docs/screenshots/system-prompt.ja.webp) | ![ツール](docs/screenshots/tools.ja.webp) |
| **権限・サンドボックス・フック** | **最小のハーネス** |
| ![権限](docs/screenshots/permissions.ja.webp) | ![最小のハーネス](docs/screenshots/mini.ja.webp) |

## 使い方

### 画面の見かた

- **左のメニュー**: トピックを選ぶ
- **中央のページ**: ① ② ③ … の順に進める。実験ごとに、実行する前に予想 (✓ 成功する / ✕ 拒否される) を出し、実行した後に結果を要約する。失敗のケースも実験の 1 つ
- 多くのページにある **実行コンソール**: ハーネス (Claude Code / Codex CLI / pi)、プロンプト、台本のシナリオ、LLM の応答のしかたを選ぶ。ハーネスのコンテナ内で実行するコマンドラインが表示され、編集できる。実行後は シーケンス図 / LLM リクエスト / ハーネスの出力 / stderr / リポジトリの変更 のタブ
- **右の HTTP トレース**: LLM へのリクエストすべて (クリックで中身と答え) と、ハーネスが報告したツールの実行 (メモの行)。左端の ⟩ で閉じられる
- **ヘッダーの「LLM の応答」**: 台本 (既定。鍵は不要)、手動 (すべてのリクエストにあなたが答える)、本物の API に中継 (`.env` が必要)

### はじめての 10 分

1. **ループを 1 周ずつ見る**: 実行を押す。5 回のリクエスト: 読む → テストを実行 → 直す → もう一度テスト → 報告。シーケンス図の行をクリックすると、リクエストには会話の全部が入っていて、新しいのは最後の 2 件だけだと分かる。タブを Codex CLI と pi に切り替えて同じことを実行する
2. **あなたがモデル**: 手動モードで実行し、最初のリクエストにツール呼び出しで答え、次にテキストだけで答える。存在しないツールを呼んで、ハーネスのエラーメッセージも読む
3. **システムプロンプト** と **ツールの定義と結果**: 指示・環境の情報・ツールをハーネスがどこに置き、どれくらいの大きさか
4. **権限・サンドボックス・フック**: 同じ作業を Claude Code の default モードと Codex の read-only サンドボックスで実行する。拒否は tool_result としてモデルに返る
5. **コンテキスト・キャッシュ・要約**: 「コンテキストがほぼ満杯」とモデルに申告させ、各ハーネスが送る要約のプロンプトを読む
6. **最小のハーネス**: 約 100 行を読み、同じゲートウェイに対して動かす

### 操作のコツ

- 台本はハーネスごとのツール名と引数の形で答えます。ある手順のツールがリクエストで宣言されていなければ、その旨をテキストで答えます
- 「先にデモのリポジトリを元に戻す」(既定でオン) は、実行の前に `git checkout . && git clean -fd` を実行します。追加のファイル (CLAUDE.md、フック、MCP の設定) が要るページは、実行の直前にそれを作り、「seed の値に戻す」を用意しています
- 台本の位置は実行ごと・会話ごと (本体、サブエージェント、要約) に進みます。自分のターミナルからのセッションはハーネスごとに 1 つの位置を共有します。「ワークスペースとファイル」でリセットできます
- ストリームを遅くすると (「ワークスペースとファイル」→ ストリームの遅延)、対話画面に文字が流れる様子が見えます

### よくあるつまずき

| 症状 | 原因と対処 |
| --- | --- |
| 実行が終わらず、トレースに「あなたの応答待ち」と出る | ゲートウェイが手動モード。右下の枠で答えるか、「LLM の応答」を台本に戻す |
| 「The scripted step wanted to call …, but this request does not declare that tool」 | ハーネスがそのツールを宣言していない (例: gpt-6.2-sol の Codex はツールを `additional_tools` に移す)。想定どおり。シナリオかハーネスを変える |
| Claude Code が 401 で再試行を続ける | `ANTHROPIC_API_KEY` なしで中継モード。Claude Code は 401 も最大 10 回再試行する。実行を止め、鍵を入れるか台本に戻す |
| Codex のコマンドが `bwrap: No permissions to create a new namespace` で失敗する | ハーネスのコンテナから `seccomp=unconfined` が外れている (docker-compose.yml を参照) |
| 何かおかしい | 「ワークスペースとファイル」で元に戻す、または `docker compose down && docker compose up -d` |

## メニュー

| メニュー | 試せること |
| --- | --- |
| この playground について | 接続情報、ハーネスとは何か、登場人物、3 つの応答モード、おすすめの順番 |
| ループを 1 周ずつ見る | 各ハーネスで「テストを直して」: 1 周ごとのリクエスト、リクエストの増え方、何もせずに「直しました」と言うモデル |
| あなたがモデル | ハーネスのリクエストに自分で答える: ツール呼び出し、テキスト、存在しないツール、エラー、巨大な usage の申告 |
| ワイヤ形式とストリーミング | Anthropic Messages・OpenAI Responses・Chat Completions の手書きリクエスト、イベントストリーム、3 形式すべてで動かす pi |
| API エラーと再試行 | モデル側の 529 / 429 / 500 と、ハーネスごとの再試行の間隔と回数 |
| システムプロンプト | 指示と環境の情報の置き場所、大きさ、リクエストごとに変わる部分、モデルで変わる Codex のプロンプト |
| ツールの定義と結果 | ツールの一覧、同じ仕事の 3 つの形、結果の形式、存在しないツールと間違った引数、並列の呼び出し、長い出力の切り詰め |
| CLAUDE.md・AGENTS.md・スキル | どのハーネスがどのファイルを読み、リクエストのどこに入るか。スキルは名前で並び、必要なときに読み込まれる |
| コンテキスト・キャッシュ・要約 | リクエストの増え方、cache_control の位置、要約のリクエストと作り直された履歴 |
| 権限・サンドボックス・フック | Claude Code の権限モード、Codex のサンドボックスモード、権限のない pi、ワークスペースの外への書き込み、PreToolUse フックと pi の拡張 |
| サブエージェント | Claude Code の Agent ツール: 自分のプロンプトとツールを持つ 2 本目の会話が並行して進む |
| MCP とツールの遅延読み込み | 3 つのハーネスに MCP サーバーをつなぐ: 後から読み込まれるツール定義、ToolSearch、codemode、JSON-RPC のログ |
| セッションと再開 | ディスク上のセッションファイルと、再開すると履歴が送り直されること |
| 組み込み (JSON 出力) | claude stream-json・codex exec --json・pi --mode json を並べる |
| 最小のハーネス | 約 100 行のループを同じゲートウェイに対して動かし、スイッチで壊してみる |
| LLM リクエスト | 記録したリクエストすべてを読み解き、任意の 2 つを比べる |
| ワークスペースとファイル | デモのリポジトリ、ハーネスの設定ファイル、git diff、リセット、ゲートウェイの設定 |

## seed の中身

| ハーネスのコンテナ内のパス | 内容 |
| --- | --- |
| `/home/node/work/calc` | デモのリポジトリ (git): `src/calc.js` (`add()` が `a - b` を返す)、`test/calc.test.js`、`npm test` = `node --test --test-isolation=none` |
| `~/.codex/config.toml` | `model = "gpt-5.5"`、プロバイダー `playground` → `http://playground:4000/openai/v1` (Responses)、ダミーの鍵は `PLAYGROUND_API_KEY`、実行 ID のヘッダーは `PLAYGROUND_RUN_ID` から。モデル移行の案内は表示済みにしてある |
| `~/.pi/agent/models.json`、`settings.json` | プロバイダー `playground` (Anthropic Messages)・`pg-responses`・`pg-chat` → ゲートウェイ。既定のモデル `claude-opus-5-5`、プロジェクトの信頼は常に、起動アニメーションはオフ |
| `~/.claude.json`、`~/.claude/settings.json` | 初回設定済み、ダミーの鍵は承認済み。設定は空 |
| 環境変数 | `ANTHROPIC_BASE_URL=http://playground:4000/anthropic`、`ANTHROPIC_API_KEY=sk-ant-playground-dummy`、`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`、`PI_OFFLINE=1` |
| `/opt/seed/extras` | `weather-mcp.mjs` (小さな MCP サーバー)、`guard-extension.ts` (pi の拡張)、`block-npm-test-hook.sh` (Claude Code のフック) |

## しくみ

```mermaid
flowchart LR
  B[ブラウザ<br/>Playground UI :3200] -->|/api/runs, /api/fs, SSE| P[playground サーバー<br/>Node 24]
  P -->|起動・停止、stdout| R[runner :7070]
  subgraph H[ハーネスのコンテナ — 内部ネットワークのみ]
    R --> C[claude] & X[codex] & I[pi]
  end
  C & X & I -->|/anthropic/v1/messages<br/>/openai/v1/responses<br/>/openai/v1/chat/completions| G[LLM ゲートウェイ :4000<br/>playground サーバー内]
  G -->|台本 / 手動| G
  G -.->|中継・.env の鍵| U[api.anthropic.com<br/>api.openai.com]
  P -->|トレース、実行、応答待ち| B
```

- ハーネスのコンテナは docker の内部ネットワークにしかつながっていません。ハーネスはインターネットに出られないので、モデルへのリクエストはすべてゲートウェイを通り、トレースから隠れるものがありません
- UI から始めた実行には `PLAYGROUND_RUN_ID` が付きます (Claude Code は `ANTHROPIC_CUSTOM_HEADERS`、Codex は `env_http_headers`、pi は models.json のヘッダー)。ゲートウェイはこれで実行ごとにリクエストをまとめ、実行ごと・会話ごとに台本を進めます
- 台本 (`playground/server/scenarios.ts`) は抽象的な手順の並びで、ハーネスごとのツールに変換されます。エンコーダ (`server/wire.ts`) が 3 つの API のイベントストリームを作ります
- ツールの実行は、ハーネスの JSON 出力 (`claude -p --output-format stream-json`、`codex exec --json`、`pi --mode json`) から読み取り、リクエストの間に描きます

## Claude Code 2.1.341・Codex CLI 0.177.0・pi 1.9.1 で確認した挙動 (実測)

- 「hello」の最初のリクエスト: Claude Code 約 50 KB (ツール定義 12 個、system ブロック 3 つ — その 1 つ `x-anthropic-billing-header: cc_version=…` はリクエストごとに変わる — と、会話の途中に置かれる環境情報の `role: "system"` メッセージ)、Codex 約 36 KB (`instructions` はなく、21,299 文字の developer メッセージ、スキルと権限の説明、`<environment_context>`、ツール 7 個)、pi 約 5.5 KB (2,358 文字の system ブロック 1 つ、ツール 4 個)
- headless モードの Claude Code は「a Claude agent, built on Anthropic's Claude Agent SDK」と名乗り、既定のモデルは `claude-opus-5-5`、`thinking: {type: "adaptive"}`
- Codex のリクエストはモデル名で変わる: `gpt-6.2-sol` (Codex の既定) では最初のリクエストが約 57.5 KB になり、ツールは入力の `additional_tools` 項目に移り、中心のツールは V8 isolate で JavaScript を実行する `exec`
- 編集: Claude Code `Edit {file_path, old_string, new_string}`、Codex `apply_patch` (Lark 文法を持つ custom ツール。モデルが差分を書く)、pi `edit {path, edits: [{oldText, newText}]}`
- ツールのエラーは tool_result で返る: `<tool_use_error>Error: No such tool available: NoSuchTool</tool_use_error>` (Claude Code)、`unsupported call: no_such_tool` (Codex)、`Tool nosuch not found` (pi)
- Claude Code `-p` の既定の権限: Bash `npm test` → 「This command requires approval」、Edit → 「Claude requested permissions to write to …, but you haven't granted it yet.」。plan モードは終了コード 1。対話画面の auto モードは、サーバー側の安全確認を Anthropic 以外のゲートウェイ越しには実行できず、操作ごとの承認を求める
- Codex はコマンドを bubblewrap の中で実行する。既定の docker コンテナでは、すべてのコマンドが `bwrap: No permissions to create a new namespace…` で失敗する。`-s read-only` では `apply_patch` → 「approval request failed」(exec は承認の依頼を自動で断る)。`-s` を付けないときの exec のサンドボックスはプロジェクトの信頼で決まり、信頼していないディレクトリでは read-only、seed で信頼済みのワークスペースでは workspace-write だった
- pi には権限の確認がない。10 行の拡張 (`pi.on("tool_call", …)`) で呼び出しを止められ、Claude Code の PreToolUse フック (exit 2) はシェルスクリプトで同じことをする
- 長い出力 (`seq 1 30000`、165 KB): Claude Code はファイルに保存して 2 KB のプレビューとパスを送り、Codex は先頭と末尾を残して「…32224 tokens truncated…」、pi は最後の 2,000 行とログのパスを送る
- MCP のツールは 3 つとも後から読み込む: Claude Code は名前だけ並べて ToolSearch (`tool_reference`) で読み込み、Codex は遅延の名前空間を並べ (見つける前に呼ぶと `unsupported call`)、pi は JavaScript を実行する `codemode` ツール経由で使わせる
- Claude Code の Agent ツールはサブエージェントを非同期に起動する: サブエージェントが自分の会話 (`cc_is_subagent=true`、3,639 文字のプロンプト、ツール 5 個) を進めるあいだ、親も進む。報告は `role: "system"` のメッセージで戻る
- 要約: Claude Code は「CRITICAL: Respond with TEXT ONLY…」を送り、「This session is being continued from a previous conversation that ran out of context…」で続ける。pi は別の「context summarization assistant」のリクエストを使い、Codex はツールなしで「You are performing a CONTEXT CHECKPOINT COMPACTION…」を送る
- 再試行: Claude Code 529 → 0.5 秒、429 (retry-after 2) → 2.4 秒、500 → 2.4 秒 (最大 10 回、401 も再試行)。Codex 429 → 2.0 秒、500 → 0.19 秒、503 → 0.37 秒 (5 回)。pi 2 秒、4 秒、8 秒 (3 回、retry-after は使わず、401 は再試行しない)
- 再開は、ハーネスが自分のセッションファイルから履歴の全部を送り直すこと: `~/.claude/projects/…/<id>.jsonl`、`~/.codex/sessions/YYYY/MM/DD/rollout-….jsonl`、`~/.pi/agent/sessions/--home-node-work-calc--/….jsonl`

中継モード (passthrough) は、本物の API ではなく代わりの上流サーバーで確認しました。

## 開発

```sh
docker compose up -d harness
cd playground && npm install
npm run check    # tsc (フロントエンド + サーバー)
npm run build    # Vite で dist/ にビルド (playground のイメージは dist/ と一緒に `node server/index.ts` を実行する)
```

playground サーバーは runner (`RUNNER_URL`、compose 内では `http://harness:7070`) に届く必要があり、ハーネスは `http://playground:4000` のゲートウェイに届く必要があるので、変更のたびに `docker compose up -d --build playground` するのがいちばん簡単です。`npm run dev` (Vite :3200、サーバー :3201) は、runner をホストから届くようにした場合に UI の作業にだけ使えます。

| パス | 内容 |
| --- | --- |
| `docker-compose.yml` | harness (内部ネットワーク、seccomp / apparmor unconfined) + playground |
| `harness/Dockerfile` | 固定したハーネスの版、ゲートウェイを指す環境変数 |
| `harness/runner/index.ts` | ハーネスのプロセスを起動して出力を流す。ファイル・exec・リセット・セッションの API |
| `harness/seed/` | デモのリポジトリ、ハーネスの設定ファイル、MCP サーバー、フック、pi の拡張 |
| `playground/server/gateway.ts` | LLM ゲートウェイ: 記録、台本 / 手動 / 中継 |
| `playground/server/wire.ts` | 3 つの API のリクエストの読み取りと応答の組み立て |
| `playground/server/scenarios.ts` | 台本のモデル |
| `playground/server/mini.ts` | 最小のハーネス |
| `playground/src/pages/` | 1 ページ 1 ファイル |

## うまく動かないとき

- **3200 番ポートが使われている**: docker-compose.yml の `127.0.0.1:3200:3200` の左側を変える (`PLAYGROUND_URL` も)
- **イメージの取得に失敗する**: Dockerfile は Docker Hub のレート制限を避けるため `public.ecr.aws/docker/library` から `node` イメージを取得する
- **ハーネスのコンテナが unhealthy**: `docker compose logs harness`

## ライセンス

[MIT](LICENSE)。ハーネスはビルド時に npm からそれぞれのライセンスでインストールされ (Claude Code: プロプライエタリ、Codex CLI: Apache-2.0、pi: MIT)、このリポジトリには含まれません。
