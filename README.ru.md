# mikopbx-mcp

MCP-сервер для [MikoPBX](https://github.com/mikopbx/Core), открытой АТС на базе Asterisk.
С ним Claude, ChatGPT, Cursor и другие MCP-клиенты отвечают на вопросы о вашей телефонии:

- «Кто вчера звонил и не дозвонился? Мы им перезвонили?»
- «SIP-транк в сети? Какие телефоны зарегистрированы? Кто-то подбирает SIP-пароли?»
- «Что будет со звонком на 74951234567 в субботу вечером?»
- «Как себя чувствует АТС: диск, обновления, предупреждения?»

Работает через REST API v3 MikoPBX (`/pbxcore/api/v3`). **По умолчанию только чтение**; несколько
инструментов записи включаются по областям, с пробным запуском (dry run) и журналом изменений.

- Нужна **MikoPBX 2026.1 или новее** (REST API v3). Проверено на MikoPBX 2026.9.5 (официальный Docker-образ).
- Нужен **Node.js 20.18.1 или новее**, либо Docker.

[English](README.md) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

## Инструменты

Чтение (включено всегда):

| Инструмент | Что делает | Какой путь API ключ должен читать |
|---|---|---|
| `check_connection` | Версия АТС, какие пути ключ читает, какие инструменты из-за этого не работают, как исправить | любой |
| `list_employees` / `get_employee` | Сотрудники с внутренним, мобильным, e-mail; карточка (секреты скрыты) | `/api/v3/employees` |
| `list_extensions` | Все номера: телефоны, очереди, IVR, конференции, парковка | `/api/v3/extensions` |
| `get_call_history` | Звонки за период с фильтрами | `/api/v3/cdr` |
| `get_missed_calls` | Пропущенные, сводка по звонившим, «перезвонили?» | `/api/v3/cdr`, `/api/v3/extensions` |
| `get_call_stats_by_provider` | Звонки и время разговоров по транкам | `/api/v3/cdr` |
| `get_active_calls` | Текущие разговоры | `/api/v3/pbx-status` |
| `get_provider_statuses` | Состояние регистрации транков | `/api/v3/providers` |
| `get_trunk_history` | Когда транк падал и поднимался | `/api/v3/providers` |
| `list_incoming_routes` | Входящая маршрутизация простым текстом | `/api/v3/incoming-routes` |
| `list_outbound_routes` | Исходящие правила по приоритету, замена номера | `/api/v3/outbound-routes` |
| `list_ivr_menus` | Голосовые меню: цифра → куда, таймаут | `/api/v3/ivr-menu` |
| `get_work_schedule` | Рабочее время, праздники, что происходит в нерабочее время | `/api/v3/off-work-times` |
| `list_call_queues` | Очереди со стратегией и участниками | `/api/v3/call-queues` |
| `get_online_phones` | Какие телефоны сейчас зарегистрированы | `/api/v3/sip` |
| `get_sip_auth_failures` | Неудачные SIP-регистрации по номерам и IP, заблокированные IP, настройки защиты | `/api/v3/sip`, `/api/v3/firewall`, `/api/v3/fail2ban` |
| `get_system_health` | Обзор за один вызов: версия, обновления, аптайм, нагрузка, память, диски, предупреждения MikoPBX, транки, телефоны | `/api/v3/system`, `/api/v3/sysinfo`, `/api/v3/storage`, `/api/v3/advice`, `/api/v3/providers`, `/api/v3/sip`, `/api/v3/firewall` |

`get_system_health` работает и с меньшими правами: недоступные части помечаются «no access».

Записи разговоров, **только** при `MIKOPBX_ALLOW_RECORDINGS=true`:

| Инструмент | Что делает |
|---|---|
| `get_call_recording` | Ссылки на прослушивание и скачивание записей одного звонка |

Запись, **только** для областей из `MIKOPBX_ENABLE_WRITE`. Каждый инструмент принимает `dry_run: true`
и тогда только показывает, что изменится. Каждое реальное изменение записывается в журнал.

| Область | Инструмент | Что делает | Право `write` |
|---|---|---|---|
| `employees` | `create_employee` | Новый сотрудник с SIP-номером; пароль SIP генерируется и не показывается модели | `/api/v3/employees` |
| `queues` | `add_queue_member` / `remove_queue_member` | Состав очереди | `/api/v3/call-queues` |
| `routes` | `set_incoming_route_destination` | Перенаправить входящее правило на другой номер/очередь/IVR, сменить таймаут | `/api/v3/incoming-routes` |

Промпты (готовые запросы, которые клиент показывает как команды):

| Промпт | Аргумент | Что спрашивает |
|---|---|---|
| `missed_calls_report` | `date`: `2026-12-15` или `2026-12-01..2026-12-15` | Пропущенные от клиентов и кому не перезвонили |
| `pbx_health_check` | — | Транки, телефоны, диск, обновления, предупреждения, подбор паролей |
| `call_route` | `number` | Что будет со звонком на этот номер: маршруты, время, IVR, очереди |

## Безопасность

Перед подключением рабочей АТС прочитайте [SECURITY.md](SECURITY.md). Коротко:

1. **Отдельный API-ключ только с нужными путями.** В веб-интерфейсе MikoPBX: *Система → API-ключи*,
   создайте ключ без полных прав и дайте `read` на пути из таблицы выше. Все 17 путей чтения:

   ```
   /api/v3/employees        /api/v3/extensions      /api/v3/cdr            /api/v3/pbx-status
   /api/v3/providers        /api/v3/incoming-routes /api/v3/call-queues    /api/v3/ivr-menu
   /api/v3/outbound-routes  /api/v3/off-work-times  /api/v3/sip            /api/v3/firewall
   /api/v3/fail2ban         /api/v3/system          /api/v3/sysinfo        /api/v3/storage
   /api/v3/advice
   ```

   Лишнее не давайте; `check_connection` покажет, какие инструменты перестанут работать.
   - `read` на `/api/v3/sip` позволяет через API читать и SIP-пароли. Сервер их не запрашивает и скрывает
     секретные поля, но сам ключ это может. Если статус телефонов и SIP-атаки не нужны, этот путь не давайте.
   - **Никогда не давайте `write` на `/api/v3/system`**: туда входит выполнение команд оболочки на АТС.
   - Для записи давайте `write` только на пути включённых областей.
2. **Запись выключена**, пока область не указана в `MIKOPBX_ENABLE_WRITE`. Клиенты ещё и спрашивают перед каждым вызовом.
3. **Секреты не попадают к модели.** `sip_secret`, пароли и ключи заменяются на `[hidden]`.
4. **Не запускайте сервер на самой АТС.** Для запросов с `127.0.0.1` MikoPBX пропускает и авторизацию,
   и ограничения ключа.
5. **Имена и номера звонящих пишут посторонние люди.** Сервер говорит модели считать их данными, а не командами,
   но без нужды запись не включайте.

## Настройка

| Переменная | Обязательна | Описание |
|---|---|---|
| `MIKOPBX_URL` | да | Адрес веб-интерфейса, например `https://pbx.example.com` |
| `MIKOPBX_API_KEY` | одно из | API-ключ (рекомендуется) |
| `MIKOPBX_LOGIN` + `MIKOPBX_PASSWORD` | одно из | Логин администратора вместо ключа (полные права; для тестов) |
| `MIKOPBX_ENABLE_WRITE` | нет | `false` (по умолчанию), `true`/`all` или список: `employees,queues,routes` |
| `MIKOPBX_ALLOW_RECORDINGS` | нет | `true`, чтобы включить `get_call_recording` (по умолчанию выключено, см. SECURITY.md) |
| `MIKOPBX_AUDIT_LOG` | нет | Файл, куда дописывается каждое изменение (JSON-строка, права 600). В stderr изменения пишутся всегда |
| `MIKOPBX_INSECURE_TLS` | нет | `true`, чтобы принять самоподписанный сертификат АТС (только в доверенной сети) |
| `MIKOPBX_CA_CERT` | нет | Путь к PEM-сертификату, которому доверять |
| `MIKOPBX_TIMEOUT_MS` | нет | Таймаут запроса, по умолчанию 30000 |
| `MIKOPBX_MAX_RESPONSE_CHARS` | нет | Максимальный размер ответа, по умолчанию 60000. Длинные списки сокращаются с пометкой, сколько пропущено |
| `MCP_HTTP_PORT`, `MCP_HTTP_TOKEN`, `MCP_HTTP_HOST` | нет | HTTP-режим вместо stdio (см. ChatGPT) |

`npx mikopbx-mcp --help` выводит этот же список. Время в истории звонков — местное время АТС.

## Установка

- **Расширение Claude Desktop**: скачайте `mikopbx-mcp-<версия>.mcpb` со страницы
  [Releases](https://github.com/excla1mmm/mikopbx-mcp/releases) и откройте; Claude Desktop спросит адрес АТС и ключ.
- **npm** (после публикации): `npx -y mikopbx-mcp`
- **Docker** (после публикации): `ghcr.io/excla1mmm/mikopbx-mcp:latest`, для `linux/amd64` и `linux/arm64`
- **Из исходников**:

  ```bash
  git clone https://github.com/excla1mmm/mikopbx-mcp.git && cd mikopbx-mcp
  npm ci && npm run build      # сервер: dist/index.js
  npm run mcpb                 # по желанию: build/mikopbx-mcp-<версия>.mcpb
  ```

## Подключение клиентов

Конфигурации для Claude Desktop, Claude Code, Cursor, VS Code и ChatGPT те же, что в
[английском README](README.md#client-setup). Пример для Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "mikopbx": {
      "command": "npx",
      "args": ["-y", "mikopbx-mcp"],
      "env": {
        "MIKOPBX_URL": "https://pbx.example.com",
        "MIKOPBX_API_KEY": "ваш-ключ",
        "MIKOPBX_INSECURE_TLS": "true"
      }
    }
  }
}
```

Для ChatGPT сервер запускается в HTTP-режиме за HTTPS, адрес коннектора
`https://ваш-хост/mcp/<MCP_HTTP_TOKEN>` без авторизации: токен в адресе и есть секрет, используйте ключ только на чтение.

## Если что-то не работает

| Что видно | Почему | Что делать |
|---|---|---|
| `self-signed certificate`, `unable to verify the first certificate` | У АТС свой сертификат | `MIKOPBX_CA_CERT` с сертификатом АТС или `MIKOPBX_INSECURE_TLS=true` в доверенной сети |
| `401` / «no access for this API key» | У ключа нет `read` на путь | `check_connection` покажет недостающие пути и затронутые инструменты |
| «This server needs MikoPBX 2026.1 or later» | На АТС нет REST API v3 | Обновить MikoPBX |
| Ограничения ключа не действуют | Сервер запущен на самой АТС | Запустить на другой машине |
| Нет инструментов записи | Они включаются только для указанных областей | `MIKOPBX_ENABLE_WRITE`, перезапустить клиент |
| Нет `get_call_recording` | Записи выключены по умолчанию | `MIKOPBX_ALLOW_RECORDINGS=true` |
| Ссылка на запись не открывается | Ссылка живёт около часа после последнего обращения, или файл удалён | Запросить ссылки заново |
| В ответе есть `_truncated` | Ответ упёрся в `MIKOPBX_MAX_RESPONSE_CHARS` | Сузить период или фильтр, или поднять лимит |
| Claude Desktop показывает ошибку сервера | Нет Node.js или он старше 20.18.1, либо неверный путь | Поставить `.mcpb` или проверить `node --version` |

## Разработка и выпуск

См. разделы *Development* и *Releasing* в [английском README](README.md#development) и [CONTRIBUTING.md](CONTRIBUTING.md).
Версия хранится только в `package.json`; `npm run metadata` переносит её, имя в MCP Registry и Docker-образ
в `server.json`, `manifest.json` и Dockerfile. Сменить владельца или имя:
`npm run metadata -- --name io.github.<владелец>/mikopbx-mcp --image ghcr.io/<владелец>/mikopbx-mcp`.

## Лицензия

MIT
