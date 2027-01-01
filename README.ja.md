# Phinterpriter

[English](README.md) | **日本語**

英語と日本語で同じチャンネルの会話に参加できる Discord ボットです。英語の投稿には日本語訳を、日本語の投稿には英訳を返信します。[Arkor](https://arkor.dev) 上で動作し、翻訳には Google Cloud の Gemini を使います。

- 返信でメンション通知を送りません。元の投稿を編集・削除すると、訳文にも反映されます。
- コード、リンク、メンション、カスタム絵文字はそのまま残します。
- 日英以外の言語の投稿、ほかのボットの投稿、絵文字だけの投稿などには返信しません。
- Gemini の利用に 1 日あたりの予算を設定できます。

> [!IMPORTANT]
> 導入前に、翻訳のためにメッセージを Google Cloud に送信することをメンバーに知らせてください。
> ボットは閲覧できるすべてのチャンネルを読み取ります。翻訳したいチャンネルだけで **チャンネルを見る** 権限を付与してください。

## 導入手順

管理権限のある Discord サーバー、Google Cloud の請求先アカウント、[gcloud CLI](https://cloud.google.com/sdk/docs/install)、Arkor のチームが必要です。セットアップ用のスクリプトを手元で実行できるよう、このリポジトリをフォークし、フォークしたリポジトリをクローンします。

### 1. Discord

1. [Developer Portal](https://discord.com/developers/applications) でアプリケーションを作成します。
2. **Bot** で **Message Content Intent** をオン、**Public Bot** をオフにし、トークンをコピーします。
3. **OAuth2** で `bot` スコープを選び、**View Channels**、**Send Messages**、**Send Messages in Threads**、**Read Message History** の権限を指定します。生成された招待 URL を開き、サーバーにボットを追加します。

### 2. Arkor

フォークしたリポジトリをインポートし、**Configure variables and bindings before the first deploy** を選択します。**Settings › OIDC federation** で OIDC 連携を有効にし、発行者に **Team** を選びます。ここに表示されるチーム ID（`team_…`）とプロジェクト ID（`project_…`）を次の手順で使います。

### 3. Google Cloud

ボットは [OIDC 連携](https://arkor.dev/docs/projects/oidc-federation)で認証するため、サービスアカウントの鍵を作成・保管する必要はありません。`gcloud` にログインし、リポジトリのルートで次のコマンドを実行します。Google Cloud のプロジェクト ID と請求先アカウント ID、Arkor のチーム ID とプロジェクト ID は自分のものに置き換えてください。

```bash
infra/setup-gcp.sh project    --project my-translator --billing-account 000000-000000-000000
infra/setup-gcp.sh federation --project my-translator --arkor-team team_…
infra/setup-gcp.sh allow      --project my-translator --arkor-project project_…
```

`federation` が出力する `GCP_WIF_PROVIDER` の値を控えます。

必要に応じて、月間利用額が上限に達したときに Google 側で Gemini を一時停止するよう設定できます。金額は請求先アカウントの通貨で指定します。

```bash
infra/setup-gcp.sh spend-cap --project my-translator --billing-account 000000-000000-000000 --monthly-cap 50
```

### 4. 環境変数と動作確認

Arkor のプロジェクトに次の環境変数を設定してデプロイします。通常は 1 分以内にボットが接続します。

| 変数名              | 値                                                                        |
| ------------------- | ------------------------------------------------------------------------- |
| `DISCORD_BOT_TOKEN` | ボットのトークン。**Secret** にチェックを入れます                         |
| `DISCORD_GUILD_ID`  | 対象のサーバー ID。ほかのサーバーの投稿は無視します                       |
| `GCP_PROJECT_ID`    | Google Cloud のプロジェクト ID                                            |
| `GCP_WIF_PROVIDER`  | `federation` が出力した `//iam.googleapis.com/projects/…/providers/arkor` |
| `MAX_USD_PER_DAY`   | 任意。Gemini の 1 日の予算（米ドル）。既定値は `1`                        |
| `KEEP_TERMS`        | 任意。翻訳せずに残したい固有名詞などをカンマ区切りで指定します            |

ボットが閲覧できるチャンネルで「会議は何時からですか？」と投稿し、英訳が返信されることを確認します。元の質問を編集すると、訳文も更新されます。

## 仕組み

1 つの Durable Object が Discord Gateway との WebSocket 接続を維持し、30 秒ごとに接続を確認します。毎分実行される cron ジョブがデプロイ後にボットを起動し、新しい OIDC トークンを渡します。再起動後にセッションを再開できると、切断中の投稿も翻訳します。

ボットは元の投稿と訳文の ID、チャンネル ID、本文のハッシュなどを 30 日間保持します。本文自体はボットのストレージにもログにも残しません。

Gemini を呼び出す前に、そのリクエストにかかり得る最大額をその日の予算から差し引き、使用量が判明した時点で精算します。予算を使い切ると、日本時間の翌日午前 0 時まで翻訳を停止します。

メンバーごとの利用枠は 1 時間あたり 60,000 文字です。投稿の文字数に加え、翻訳の指示文として 1 件あたり 200 文字を計上します。

## 開発

Node.js 24.10 以上と pnpm 12.15.0 を使います。テストは認証情報なしでローカルで実行できます。

```bash
pnpm install --frozen-lockfile
pnpm check  # 型、リント、フォーマットを確認
pnpm test   # ボットをビルドし、Discord、Google、Arkor を模した環境でテスト
```

不具合の報告や変更の提案は [CONTRIBUTING.md](CONTRIBUTING.md) をご覧ください。脆弱性は [SECURITY.md](SECURITY.md) の手順に従って非公開でご報告ください。

## ライセンス

Copyright 2026 Arkor and Contributors.

[MIT ライセンス](LICENSE-MIT) または [Apache ライセンス 2.0](LICENSE-APACHE) のいずれかを選んで利用できます。[NOTICE](NOTICE) もご覧ください。
