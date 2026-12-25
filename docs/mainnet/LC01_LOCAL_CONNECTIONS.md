# LC01: запуск Full, Lite и собственного SDK-хоста

**Один профиль — те же семь Mainnet-инструментов.** Один раз создайте профиль в терминале оператора; в чате агента новых кнопок, ключей и HTTP-инструментов нет. Управление профилями не доступно через MCP.

| Действие | Full (из корня) | Lite (один файл, npm не нужен) |
|---|---|---|
| Мастер настройки, без обращения к RPC | `node aisn connections add` | `node clients/aisn-mainnet-local.mjs connections add` |
| Список профилей без endpoint/handle | `node aisn connections list` | `node clients/aisn-mainnet-local.mjs connections list` |
| Запуск MCP с профилем my-rpc | `node aisn mainnet-local --profile my-rpc mcp` | `node clients/aisn-mainnet-local.mjs --network solana-mainnet --profile my-rpc` |
| Альтернативный явный запуск | `node aisn connections use my-rpc -- mcp` | `node clients/aisn-mainnet-local.mjs connections use my-rpc -- mcp` |
| Посмотреть каталог, без RPC | `node aisn mainnet-local --profile my-rpc tools` | через MCP `tools/list` |
| Операторская ротация/отключение/удаление | `node aisn connections rotate my-rpc`, `disable my-rpc`, `remove my-rpc` после `connections` | те же команды после `node clients/aisn-mainnet-local.mjs connections` |

Вне checkout укажите абсолютный путь к единственному файлу Lite. Для хостов с фиксированными аргументами задайте не секретный `AISN_CONNECTION_PROFILE` **вместо** `--profile`. Совместный selector или профиль плюс `AISN_MAINNET_RPC_URL` вызывают отказ, а не неявное переключение. Явный Devnet-селектор не принимает Mainnet-профиль. Каталог зависит от полномочий: восьмой инструмент появляется только при `scope=read-simulate` **и** `AISN_MAINNET_ALLOW_SIMULATE=1`; подпись и отправка невозможны. Запуск и просмотр каталога не проверяют ключ внешним запросом.

**Настройка, цена и жизненный цикл:** [регламент оператора](LC01_OPERATOR.md) содержит полный мастер, noninteractive provisioning с handle (без ключа в argv), Linux Secret Service/ограниченный host env, ротацию, disable/remove, модель угроз и матрицу платформ. [Контракт адаптеров](LC01_PROVIDER_CONTRACT.md) описывает конечный список auth-форматов/методов, фильтрацию ответов и расширение отдельной службой без переписывания Core. Запрос к провайдеру может быть платным; автоматические тесты используют mock credentials/transport; результаты конкретного live-провайдера не гарантируют совместимость других. Ограничения на один вызов **не ограничивают общие расходы многих процессов**: глобальные квоты и разрешения задаются оператором отдельно.

## Для доверенного host-приложения на SDK

В собранном Full checkout есть отдельный импорт (не опубликованная standalone npm-библиотека):

```js
import { openLocalSession } from '@aisn-local/sdk/local-connections';
const session = await openLocalSession({ profileAlias: 'my-rpc' });
const tools = session.tools(); // Без RPC и раскрытия credentials.
// Только после разрешения оператора: await session.run('inspect', validatedRequest).
```

Этот подмодуль использует те же resolver, transport, SDK Gateway и контракты, что Full/Lite. Он также экспортирует низкоуровневые `readProfile`, `resolveCredential`, `createConnectionTransport`, `testConnection` **только для доверенного процесса**, не для tool registration. Не передавайте модели объекты профиля, env, обработчик credential или низкоуровневый fetch. Стандартный импорт SDK не загружает операторский модуль, файловый реестр или backend секретов. Если модель имеет shell или произвольный код от имени UID сервера, передача ей env не является изоляцией; выделите отдельный доверенный процесс с контролем доступа. Сам LC01 такой sandbox не создаёт.

## Откат только LC01

1. Остановить LC01; не удалять каталог профилей и host secret store.
2. Вернуть точные файлы предшествующего проверенного MN02-R1, включая прежний one-file Lite; не заменять отдельный Devnet Lite v0.1.2. Ни одного внешнего вызова для отката не требуется.
3. Отключить LC01-селектор из launcher. В R1 нет профилей v1. Прежний `AISN_MAINNET_RPC_URL` можно вернуть отдельно, только из доверенной конфигурации владельца. Не переносить токен из keyring в argv, чат или открытый файл.
4. Повторный запуск LC01 читает сохранённые настройки v1, но не мигрирует их автоматически при несовместимой схеме. Старые или чужие host secrets автоматически не удаляются. Отзыв уже выданного провайдером ключа, изъятие из окружения запущенного процесса и отзыв отправленного запроса — разные действия.

Изменений Worker, Observatory или защищённой AMS нет. WSL, реальный RPC и публикация требуют отдельного решения владельца.
