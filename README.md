# 青农换物圈（青岛农业大学校园以物易物网站）

独立网站，不依赖任何 App。同学打开网址就能注册、换物、建圈子。
技术：Node.js 零依赖（内置 http + SQLite），不用装任何包。

## 功能
注册/登录（密码加盐哈希）、发布闲置（分类/成色/想换什么/校区/实拍图）、搜索筛选、
交换意向（接受/婉拒）、留言点赞、创建/加入圈子、圈内发帖、失物招领/拼单/约饭公告板、
每日签到积分、排行榜、智能匹配推荐（按想换内容/校区算分并说明理由）、通知中心、违规词拦截。

## 本地运行
1. 安装 Node.js 22.5 以上版本（nodejs.org 下载 LTS 版即可）
2. 在本文件夹打开终端，运行：`npm start`
3. 浏览器打开 http://localhost:3000

## 免费部署拿到网址（推荐 Render）
1. 注册 GitHub（github.com），新建一个仓库，把本文件夹所有文件上传上去
   （网页上点 Add file → Upload files 拖进去即可）
2. 注册 Render（render.com，可用 GitHub 账号登录）
3. 点 New → Web Service → 连接刚才的 GitHub 仓库
4. 设置：Runtime 选 Node；Build Command 留空（或填 `npm install`）；
   Start Command 填 `npm start`
5. 选 Free 免费档，点 Create Web Service，等几分钟部署完成
6. Render 会给你一个网址，形如 `https://qingnong.onrender.com`，发给同学就能用

### Railway 备选
1. 注册 railway.app，用 GitHub 登录
2. New Project → Deploy from GitHub repo，选你的仓库
3. 它会自动识别 Node 并运行 `npm start`，在 Settings → Networking 里生成公开域名

## 免费档限制与数据持久化（重要）
- Render 免费档：闲置约 15 分钟会休眠，下次打开要等约 1 分钟唤醒；每月有免费时长额度。
- **数据注意**：本网站数据存在 SQLite 文件 `data.db` 里。免费档的磁盘是临时的，
  服务重启/重新部署后数据可能被清空（账号、物品都会没）。
  解决办法三选一：
  1. Render 付费加 Persistent Disk（持久盘），把环境变量 `DB_PATH` 设为持久盘路径，
     如 `/var/data/data.db`；
  2. 改用免费 Postgres（如 Neon / Supabase 免费档），需要改代码把 SQLite 换成 Postgres；
  3. 先免费档试运营，火了再升级。
- Railway 免费额度用完会停服，同样建议挂 Volume 并把 `DB_PATH` 指向 Volume 路径。

## 环境变量
- `PORT`：端口（部署平台自动注入，本地默认 3000）
- `DB_PATH`：数据库文件路径（默认 ./data.db）

## 安全提示
校内当面交换、勿提前转账；站长请定期备份 data.db。
