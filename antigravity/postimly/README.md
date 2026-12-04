# Postimly для Google Antigravity

Нативный плагин Antigravity в этой папке подключает:
- удаленный MCP-сервер `https://mcp.postimly.ru/mcp` по ключу агента (`POSTIMLY_AGENT_KEY`);
- навык `postimly` (работа с входящими задачами «Postimly: задача ABC-DEF» и «Postimly: проверь входящие»);
- хук `PreInvocation` (`hooks/inbox-notice.mjs`): в начале хода спрашивает `GET https://mcp.postimly.ru/inbox/signal` (таймаут 2 секунды, без повторов, при сбое ничего не блокирует) и добавляет агенту короткую строку, если в Postimly ждут задачи.

## 1. Создайте ключ агента

Откройте **Postimly → Настройки → MCP → «Ключи агента» → «Создать ключ»**.
Ключ начинается с `pmcp_k_` и показывается один раз.

Положите его в переменную окружения `POSTIMLY_AGENT_KEY`:
- **macOS / Linux**: добавьте `export POSTIMLY_AGENT_KEY="pmcp_k_..."` в `~/.zshrc` (или `~/.bashrc`) и перезапустите Antigravity.
- **Windows (PowerShell)**: `setx POSTIMLY_AGENT_KEY "pmcp_k_..."` и откройте новое окно Antigravity.

Не коммитьте ключ и не вставляйте его в чат.

## 2. Установите плагин

### Локально (до публикации или из клона репозитория)

Скопируйте папку `antigravity/postimly` в глобальный каталог плагинов Antigravity:

```bash
mkdir -p ~/.gemini/config/plugins
cp -R antigravity/postimly ~/.gemini/config/plugins/postimly
```

### После публикации в `Aleks4ndrZakharov/postimly-plugin`

```bash
git clone https://github.com/Aleks4ndrZakharov/postimly-plugin.git /tmp/postimly-plugin
mkdir -p ~/.gemini/config/plugins
cp -R /tmp/postimly-plugin/antigravity/postimly ~/.gemini/config/plugins/postimly
rm -rf /tmp/postimly-plugin
```

Плагин подхватится автоматически на следующем ходе. Проверить статус MCP-сервера можно в Antigravity через меню **Additional Options (…) → MCP Servers** (или на странице Customizations).

> **Примечание про заголовок авторизации:** если ваша сборка Antigravity не подставляет `${POSTIMLY_AGENT_KEY}` в `headers` внутри `mcp_config.json`, подставьте ключ локально в `~/.gemini/config/plugins/postimly/mcp_config.json` (файл хранится только на вашей машине, права `chmod 600`). Хук `hooks/inbox-notice.mjs` всегда читает `POSTIMLY_AGENT_KEY` из окружения.

## 3. Проверка

1. Убедитесь, что в списке MCP-серверов появился `postimly`.
2. Напишите агенту: `Postimly: проверь входящие`.
3. Создайте задачу в Postimly кнопкой «Отправить агенту» и отправьте любое сообщение — агент получит уведомление от хука и сообщит о задаче.

## Отключение и удаление

- Отключить плагин можно на странице Customizations в Antigravity.
- Удалить: `rm -rf ~/.gemini/config/plugins/postimly` и отозвать ключ в **Postimly → Настройки → MCP → «Ключи агента»**.

## Локальная подготовка Reels

Если Reel ещё не разобран, откройте workflow Postimly. Однократная установка и проверка помощника описаны в [общей инструкции](../../README.md#однократная-настройка-подготовки-reels). В команде проверки используйте `--client antigravity`.
Мастер `node setup.mjs --client antigravity` сохраняет тот же проверенный ключ для плагина и раннера.
