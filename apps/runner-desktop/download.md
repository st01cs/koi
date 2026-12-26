# D13 离线更新包获取（I11、I12，I19 的手动获取部分）

从本地普通文件复制整包。只获取和验证，不联网、不挂载、不安装。在仓库根目录运行，使用独占的当前用户私有缓存目录（0700）。输入放在缓存之外，缓存及其父目录必须可信，同一缓存通过 `.download.sqlite` 排他锁防止并发写入。进程退出后自动释放锁，遇到占用时稍后重试。

```sh
mkdir -m 700 ./update-cache
node tooling/runner-download.ts /media/update.dmg /media/update.json /media/update.sig /trusted/publisher.pem ./update-cache
```

从独立可信渠道预置发行者的 Ed25519 公钥（SPKI PEM），不要采用介质自带的公钥。`update.sig` 是对 `update.json` 原始字节（包括换行）的 64 字节二进制签名。清单只含 `kind`（固定为 `runner-offline-update-v1`）、`bytes`（正整数，总字节数）和 `sha256`（整包摘要，64 位小写十六进制）。

- 退出 0 输出 JSON。`ready` 指向 `<sha256>.dmg`，`resumedAt` 为续传起点，命中已验证缓存时等于总长度。每次都重新验证签名和完整文件摘要。
- 退出 1 表示读取或验证失败。介质中断时保留 `.dmg.part`，恢复完整源文件后重跑原命令。整包校验失败会丢弃错误的临时副本。已发布的缓存文件损坏则拒绝使用，不覆盖，请换空缓存重试。不要使用临时文件。
- 退出 2 表示参数有误。仅在签名、长度和摘要全部通过后才将临时文件改名。

合成测试用 `pnpm exec vitest run tooling/runner-download.test.ts`。这不验证正式发行密钥、Apple 签名或公证，也不判断版本是否允许升级或回滚。
