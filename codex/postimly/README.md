# Postimly для Codex

Плагин Codex в этой папке дает навык `postimly` (фразы «Postimly: задача ABC-DEF» и «Postimly: проверь входящие») и необязательный хук. **MCP-сервер Postimly нужно подключить вручную**: плагин Codex не может хранить ваш ключ, поэтому ключ передается через переменную окружения.

## 1. Установить плагин

```bash
codex plugin marketplace add Aleks4ndrZakharov/postimly-plugin
codex plugin add postimly@postimly
```

Каталог плагинов Codex лежит в `.agents/plugins/marketplace.json` корня репозитория, плагин в `codex/postimly`. Команды сверены с `codex plugin --help` и `codex plugin marketplace add --help` (Codex CLI 0.170.0); установка в живом сеансе здесь не проверялась.

## 2. Подключить MCP-сервер

### Способ А: статический ключ агента (рекомендуется)

1. Создайте ключ: Postimly → Настройки → MCP → «Ключ агента».
2. Положите ключ в переменную окружения `POSTIMLY_AGENT_KEY` вашей оболочки (macOS и Linux: строка `export POSTIMLY_AGENT_KEY=...` в профиле оболочки; Windows: `setx POSTIMLY_AGENT_KEY "..."`, затем откройте новое окно терминала). Не коммитьте ключ и не вставляйте его в чат.
3. Подключите сервер одной командой:

```bash
codex mcp add postimly --url https://mcp.postimly.ru/mcp --bearer-token-env-var POSTIMLY_AGENT_KEY
```

Флаги `--url` и `--bearer-token-env-var` взяты из `codex mcp add --help`. То же самое вручную в `~/.codex/config.toml`:

```toml
[mcp_servers.postimly]
url = "https://mcp.postimly.ru/mcp"
bearer_token_env_var = "POSTIMLY_AGENT_KEY"
```

Имя сервера должно быть именно `postimly`: на него ссылаются навык и хук.

### Способ Б: вход через аккаунт (OAuth)

```bash
codex mcp add postimly --url https://mcp.postimly.ru/mcp
codex mcp login postimly
```

Без браузера: `codex mcp login postimly --no-browser`. Параметр `oauth_client_id` указывать не нужно.

## 3. Хук с уведомлением (необязательно)

Файл [hooks/hooks.json](hooks/hooks.json) содержит хук `UserPromptSubmit` типа `mcp_tool`: он вызывает инструмент `postimly_inbox_notice` сервера `postimly` и добавляет к контексту одну строку, если новые задачи ждут. По документации Codex хуки плагина загружаются из `hooks/hooks.json` включенного плагина.

**Важно:** Codex требует один раз проверить и одобрить каждый хук. Откройте `/hooks` в Codex CLI, просмотрите хук `postimly_inbox_notice` и подтвердите доверие. Пока вы этого не сделали, хук пропускается. Установка или включение плагина доверие не выдает.

Если хук плагина у вас не загрузился (в документации хуки плагинов описаны для плагинов, установленных вручную в приложении Codex), скопируйте содержимое `hooks/hooks.json` в `~/.codex/hooks.json` и одобрите его в `/hooks`. Хук использует уже подключенное соединение: если сервера `postimly` нет, ошибка не блокирует ваше сообщение. Без хука ничего не ломается: фразы работают сами.

Хук срабатывает только когда вы отправляете сообщение. Простаивающий сеанс Codex он не будит.

## 4. Проверка

1. `codex mcp list`: сервер `postimly` должен быть в списке.
2. В сеансе напишите «Postimly: проверь входящие».

## Удаление

```bash
codex plugin remove postimly@postimly
codex mcp remove postimly
```

Затем отзовите ключ в Postimly (Настройки → MCP → «Ключ агента»).

## Локальная подготовка Reels

Если Reel ещё не разобран, откройте workflow Postimly. Однократная установка и проверка помощника описаны в [общей инструкции](../../README.md#однократная-настройка-подготовки-reels). В команде проверки используйте `--client codex`.
