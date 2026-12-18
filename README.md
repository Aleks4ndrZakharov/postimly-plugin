# Postimly для агентов (плагин `postimly`)

Плагин подключает **Claude Code**, **Codex** и **Google Antigravity** к вашему рабочему пространству в [Postimly](https://postimly.ru) по **ключу агента** и помогает брать задачи из входящих: «Postimly: задача ABC-DEF» и «Postimly: проверь входящие».

English summary is at the end of this file.

## Что делает плагин

- Подключает к Claude Code удаленный MCP-сервер `https://mcp.postimly.ru/mcp` с вашим ключом агента.
- Добавляет навык `postimly`: он объясняет агенту порядок работы с входящими задачами (взять задачу, прочитать карточку, показать варианты вам, сохранить, проверить, дать ссылку). Сам метод написания текстов в плагине не лежит: он приходит с сервера внутри каждой карточки задачи.
- Добавляет команду `/postimly:inbox`: проверить входящие.
- Добавляет хук: когда вы отправляете сообщение, плагин спрашивает у сервера, ждут ли новые задачи. Если да, агент получает одну строку вроде «В Postimly ждут N задач» и сообщает вам об этом; если нет, ничего не добавляется. Для этого сервер должен поддерживать инструмент `postimly_inbox_notice`.

## Чего плагин не делает

- Основные операции идут через Postimly MCP. Дополнительная подготовка Reel запускает локальный Node.js-раннер по вашему согласию. При выборе ElevenLabs аудио отправляется в ElevenLabs через ваш аккаунт. Whisper распознает аудио локально. Для обоих способов используется FFmpeg.
- Не будит простаивающий сеанс. Хук срабатывает только тогда, когда вы сами отправляете сообщение. Если сеанс открыт и вы ничего не пишете, агент о новых задачах не узнает: напишите «Postimly: проверь входящие».
- Не публикует, не подключает аккаунты и не тратит деньги на платную генерацию. Ключ агента на это не рассчитан (см. ниже).

## Что может утекший ключ

Ключ лежит у вас на компьютере. Claude Code хранит ключ подключения MCP в системном хранилище учетных данных (на macOS это Keychain). Для локального раннера отдельно предусмотрен защищенный файл `~/.postimly/agent-key`. Antigravity также хранит ключ в своем защищенном конфиге плагина. Если ключ все же попал к чужому человеку, он сможет только то, что разрешено ключам агента: читать и сохранять **ваш** контент в Postimly, работать с источниками и загружать файлы (в пределах прав, которые вы выбрали при создании ключа). Публиковать, подключать аккаунты и тратить деньги на платную генерацию ключом нельзя.

**Как отозвать ключ:** Postimly → Настройки → MCP → «Ключ агента» → отозвать. После этого сервер сразу перестанет принимать ключ. Создайте новый и обновите его в плагине (`/plugin configure postimly@postimly`).

## Требования

- Claude Code **2.1.323 или новее** (в манифесте указан `engines`; хук типа `mcp_tool` появился в Claude Code еще раньше, в 2.1.x). Проверка версии: `claude --version`.
- Аккаунт Postimly и созданный ключ агента (Настройки → MCP → «Ключ агента»).
- `git` на компьютере (Claude Code клонирует каталог из GitHub).
- Для необязательной локальной подготовки Reels: Node.js 22 или новее и FFmpeg с ffprobe. Выберите один способ транскрипции.
- Для Codex: Codex CLI с поддержкой `codex plugin` (проверено по `--help` версии 0.170.0), подробности в [codex/postimly/README.md](codex/postimly/README.md).

## Установка в Claude Code

**Внутри сеанса:**

```text
/plugin marketplace add Aleks4ndrZakharov/postimly-plugin
/plugin install postimly@postimly
```

Claude Code откроет окно настройки: вставьте ключ агента в поле «Ключ агента Postimly» (ввод скрыт). Затем, если нужно, выполните `/reload-plugins`.

Одной командой (нужен Claude Code 2.1.275 или новее): `/plugin install postimly --marketplace Aleks4ndrZakharov/postimly-plugin`.

**Из командной строки:**

```bash
claude plugin marketplace add Aleks4ndrZakharov/postimly-plugin
claude plugin install postimly@postimly
```

Команда `claude plugin install` не спрашивает значения настроек. Ключ введите потом в сеансе: `/plugin configure postimly@postimly`.

## Установка в Codex

Коротко: плагин Codex дает навык и (по желанию) хук, а MCP-сервер подключается вручную с ключом через переменную окружения `POSTIMLY_AGENT_KEY`. Полная инструкция: [codex/postimly/README.md](codex/postimly/README.md).

```bash
codex plugin marketplace add Aleks4ndrZakharov/postimly-plugin
codex plugin add postimly@postimly
```

## Установка в Google Antigravity

Нативный плагин Antigravity лежит в [antigravity/postimly](antigravity/postimly/README.md): подключает MCP-сервер `https://mcp.postimly.ru/mcp`, навык `postimly` и хук `PreInvocation` (`GET /inbox/signal` по `POSTIMLY_AGENT_KEY`, таймаут 2 с, работает на macOS/Linux/Windows).

```bash
git clone https://github.com/Aleks4ndrZakharov/postimly-plugin.git /tmp/postimly-plugin
mkdir -p ~/.gemini/config/plugins
cp -R /tmp/postimly-plugin/antigravity/postimly ~/.gemini/config/plugins/postimly
rm -rf /tmp/postimly-plugin
```

Подробная инструкция (включая настройку `POSTIMLY_AGENT_KEY`): [antigravity/postimly/README.md](antigravity/postimly/README.md).

## Подтверждение публикации в чате

Для Instagram, Threads и X Postimly показывает в текущем чате точный аккаунт, полный текст, все медиа в порядке публикации и время. После просмотра напишите «Подтверждаю публикацию». После правок проверьте обновленный предпросмотр и подтвердите его отдельно.

Доступность определяют действующий Postimly MCP, разрешения аккаунта и возможности конкретного клиента. Для отправки требуется выданное владельцем разрешение на делегированное выполнение. Обновление плагина сохраняет существующие разрешения. Если чат не показывает одно из вложений или сервер сообщает, что подтверждение в чате недоступно, материал остается черновиком. Для TikTok действует отдельное подтверждение по правилам платформы.

## Однократная настройка подготовки Reels

Если вы пишете сценарий по карусели или пользуетесь готовым разбором Reel, устанавливать помощника для транскрипции не нужно. Для новой карусели агент получает изображения через MCP и сохраняет разбор в Postimly. Готовому Reel могут дополнительно понадобиться кадры, если это предусмотрено задачей.

1. Попросите агента открыть `postimly_get_capabilities` и `postimly_get_workflow` для сценария. Для Reel, которому требуется локальная подготовка, workflow укажет официальный подписанный выпуск и способ запуска. Если Postimly уже подключен через MCP, отдельная установка плагина для получения инструкции не нужна.
2. Откройте корень [архива инструментов настройки 1.0.3](https://github.com/Aleks4ndrZakharov/postimly-plugin/archive/refs/tags/reel-runner-v1.0.3.zip). Здесь находятся `setup.mjs`, установщик и закреплённый ключ подписи. Для нативного плагина используйте актуальный marketplace Codex или Claude Code, в Antigravity — каталог [antigravity/postimly из ветки main](https://github.com/Aleks4ndrZakharov/postimly-plugin/tree/main/antigravity/postimly). Из корня архива запустите проверку. Замените `codex` на `claude` или `antigravity`, если работаете в другом клиенте, и выберите `elevenlabs` или `whisper`. Проверка выдаёт JSON с готовностью, проверками и следующими шагами.

   ```bash
   node setup.mjs local --client codex --provider elevenlabs
   ```

3. Если раннер отсутствует, после согласия запустите ту же команду с `--install-runner`. Для установки используется ключ подписи, закрепленный в официальном пакете. Исходники без этого ключа не устанавливают релиз.
4. Для ElevenLabs откройте одноразовое локальное окно командой `node setup.mjs --client elevenlabs` и введите ключ с доступом к Speech-to-Text. Для Whisper проверьте существующий Whisper small. При результате `EXISTING_WHISPER_NEEDS_REPAIR` восстановите модель `small.pt` в каталоге существующей установки. На чистой машине после согласия можно запустить проверку с `--provider whisper --install-whisper`. Мастер использует Python 3.10–3.12 с `venv` и устанавливает модель в отдельный каталог `~/.postimly/whisper`.
5. Если локальный ключ Postimly еще не настроен, введите его в одноразовом окне `node setup.mjs --client codex` или `node setup.mjs --client claude`. Эти команды не перенастраивают существующее MCP-подключение. Мастер `--client antigravity` одновременно настраивает нативный плагин и сохраняет тот же проверенный ключ для раннера. Ключи вводятся только в локальном окне.
6. Повторите проверку. При `status: "ready"` агент может продолжить исходную задачу по MCP workflow без повторной установки. При ошибке после начала подготовки повтор выполняется с тем же ID операции.

Для FFmpeg на macOS подходит `brew install ffmpeg` при установленном Homebrew, на Windows — `winget install --id Gyan.FFmpeg --exact`, на Debian и Ubuntu — `sudo apt install ffmpeg`. Команду системной установки выполняйте только после согласия пользователя. Мастер системные пакеты не меняет.

Если браузер не открылся, мастер укажет путь к временному закрытому файлу со ссылкой. Открывайте файл сами на своем компьютере. Не вставляйте ссылку в чат. После завершения мастер удалит файл.

## Что проверено на macOS Apple Silicon

Для подписанного раннера 1.0.1 проверены загрузка, запуск и получение одного сохранённого кадра через авторизацию Postimly. Повторная диагностика использует локальный кэш. При первом выборе Whisper проверка нашла глобальный бинарник и сообщила об отсутствующей модели `small.pt` без запроса облачного ключа.

| Клиент | Проверено |
|---|---|
| Codex CLI 0.170.0 | Нативная установка Postimly 1.0.4 в чистом профиле. CLI показывает плагин включённым. |
| Claude Code 2.1.337 | Нативная установка Postimly 1.0.4 из публичного marketplace в чистом профиле с тестовым значением ключа. Вызов хука входящих в этом профиле не проверен. |
| Antigravity CLI 1.5.25 | Строгая проверка манифеста и нативная установка Postimly 1.0.4 в чистом профиле. После установки CLI ожидает настройку MCP. |

В отдельной авторизованной сессии Codex разобраны два новых Reel подряд через ElevenLabs. Второй запуск переиспользовал результаты диагностики. Оба разбора сохранены и прочитаны через MCP. Для подтверждения всего сценария на обычном аккаунте нужен такой же прогон на чистом авторизованном профиле каждого клиента.

### Windows и WSL

Подписанный раннер 1.0.2 установился на Windows Server 2025 с Node.js 22. Проверка приняла файлы ключей с доступом владельца, отклонила файлы с правом чтения для `Everyone` и подтвердила приоритет переменных окружения. В Ubuntu 24.04 под WSL тот же раннер распознал тестовый ролик с Whisper small на CPU и вернул таймкоды слов. Проверка использовала тестовые ключи и синтетическое видео. [Результат проверки Windows и WSL](https://github.com/Aleks4ndrZakharov/postimly-plugin/actions/runs/47491245396).

## Как проверить, что все работает

1. В сеансе Claude Code выполните `/mcp`. В списке должен быть сервер `plugin:postimly:postimly` со статусом «подключен».
2. Выполните `/postimly:inbox`. Агент вызовет `postimly_get_agent_inbox` и покажет задачи или скажет, что их нет.
3. Создайте в Postimly задачу кнопкой «Отправить агенту», скопируйте фразу «Postimly: задача ABC-DEF» и вставьте ее агенту.
4. Проверка хука: отправьте любое сообщение при ожидающей задаче. Агент должен упомянуть, что в Postimly ждут задачи. Подробные сведения о срабатывании хуков: `claude --debug`.

## Как обновить

Рабочие правила Postimly выдаёт MCP через `postimly_get_capabilities`, `postimly_get_workflow` и карточки Inbox. Они обновляются на сервере. Установленная копия плагина содержит подсказки для входа в workflow и интеграцию с IDE. Обновление сервера не переписывает локальные файлы плагина. Если Postimly подключен в ChatGPT напрямую как MCP-сервер и изменился список, описание или параметры инструментов, откройте существующее подключение в разделе **Plugins**, нажмите **Refresh** («Обновить») и начните новый чат. Удалять, перепривязывать подключение или заново выдавать доступ не нужно. Для [опубликованного плагина](https://developers.openai.com/plugins/deploy/connect-chatgpt#refresh-metadata) действует отдельный процесс обновления.

В Codex обновите каталог Postimly в менеджере плагинов и переустановите или обновите плагин из каталога. В Antigravity при ручной установке замените файлы плагина свежей копией из `main` по [инструкции установки](antigravity/postimly/README.md), сохранив существующую авторизацию. Для Claude Code используйте команды ниже.

Для сторонних каталогов автообновление в Claude Code по умолчанию **выключено**. Обновление вручную:

```text
/plugin marketplace update postimly
```

или из командной строки: `claude plugin update postimly@postimly`. Потом `/reload-plugins`. Автообновление включается в `/plugin` на вкладке Marketplaces (выберите каталог `postimly`). Что нового: [CHANGELOG.md](CHANGELOG.md).

## Как удалить

```bash
claude plugin uninstall postimly@postimly
claude plugin marketplace remove postimly
```

Удаление каталога убирает и его плагины. Затем отзовите ключ в Postimly (см. выше). Если ключ вам больше не нужен, это обязательный шаг: удаление плагина само ключ на сервере не отзывает.

## Если что-то не работает

- **«Подключение не удалось» (failed) у сервера `postimly`.** Ключ отвергнут: опечатка, срок истек или ключ отозван. При ошибке заголовка Claude Code не переключается на вход через аккаунт (OAuth). Создайте новый ключ и введите его заново: `/plugin configure postimly@postimly`.
- **Старый Claude Code.** Версии старше 2.1.323 не знают поле `engines` (оно игнорируется), но хуки типа `mcp_tool` могут отсутствовать совсем. Тогда уведомление в сообщениях не появится, а фразы «Postimly: задача …» и «Postimly: проверь входящие» и команда `/postimly:inbox` работают как раньше. Обновите Claude Code.
- **Вы уже подключили Postimly через вход в аккаунт (OAuth).** Claude Code считает серверы с одинаковым адресом дубликатом и использует тот, у которого выше приоритет: подключенный вами вручную выигрывает у серверов плагинов. Тогда сервер плагина не запускается, и хук не находит `plugin:postimly:postimly`. Для разбора через MCP продолжайте пользоваться рабочим OAuth-подключением. Автоматический хук входящих зависит от сервера плагина.
- **Хук ничего не показывает.** Это нормально, если новых задач нет: сервер возвращает пустой текст. Хук никогда не блокирует ваше сообщение: при сбое или таймауте (8 секунд) сообщение уходит как обычно.
- **Windows.** Хук не использует ни PowerShell, ни bash, поэтому дополнительных программ не нужно.

## Лицензия и безопасность

MIT, см. [LICENSE](LICENSE). О проблемах безопасности: [SECURITY.md](SECURITY.md).

---

## English summary

`postimly` is a small public plugin for AI coding agents (Claude Code first, Codex second). It connects the agent to the Postimly MCP server (`https://mcp.postimly.ru/mcp`) with an **agent key**, ships a skill that handles the phrases `Postimly: задача <code>` and `Postimly: проверь входящие`, a `/postimly:inbox` command, and a `UserPromptSubmit` hook (type `mcp_tool`, tool `postimly_inbox_notice`) that adds one factual line when new tasks wait.

- **Sends nothing except requests to mcp.postimly.ru with your key.** No telemetry, no scripts or binaries run on your machine.
- **Key storage:** Claude Code keeps the key in the system credential store. A leaked key can read and save your own Postimly content, work with sources and upload files; it cannot publish, connect accounts or spend money on paid generation. Revoke it in Postimly: Settings, MCP, Agent key.
- **Does not wake an idle session:** the hook runs only when you send a message.
- **Requirements:** Claude Code 2.1.323 or newer; `git`.
- **Install (Claude Code):** `/plugin marketplace add OWNER/postimly`, then `/plugin install postimly@postimly`; enter the key when prompted. **Codex:** see `codex/postimly/README.md`.
- **Update:** third-party marketplaces do not auto-update by default; run `/plugin marketplace update postimly` or `claude plugin update postimly@postimly`.
- **Direct MCP connection in ChatGPT:** when tool names, descriptions, or schemas change, select **Refresh** on the existing connection and start a new chat. Do not remove or reconnect it just to refresh its tools.
- **Remove:** `claude plugin uninstall postimly@postimly`, then revoke the key.
- **Troubleshooting:** a rejected key shows as a failed connection (no OAuth fallback); if you already connected Postimly manually, the duplicate endpoint is resolved in favour of your manual server, so remove one of them.
