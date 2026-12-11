# 外链图片失败场景验收

在 md2pdf 编辑区粘贴以下 Markdown（不要带代码围栏）。常规项目可一起测；超时、体积和合计项目建议另开草稿分别测，避免多张图共同影响批次用时。

## 常规场景

```markdown
![404：不存在](https://raw.githubusercontent.com/jiyeqian/md2pdf/main/docs/showcase/no-such-image-md2pdf.png)

![410：已失效](https://httpbingo.org/status/410)

![401：需要登录](https://httpbingo.org/status/401)

![403：拒绝访问](https://httpbingo.org/status/403)

![503：服务器暂不可用](https://httpbingo.org/status/503)

![返回网页](https://httpbingo.org/html)

![格式不支持](https://httpbingo.org/xml)

![图片损坏](https://httpbingo.org/base64/iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB)

![分辨率过大](https://httpbingo.org/base64/iVBORw0KGgoAAAANSUhEUgAAH0AAAB9ACAIAAAAAAAAA)

![跳转：无法读取](https://httpbingo.org/redirect/1)

![非 HTTPS](http://example.com/image.png)
```

预览将原因和地址分开居中，与图题对齐。占位以纯文本显示编辑区原链接，包括协议、路径、查询参数及片段，不省略 Base64 等路径；长链接自动换行，不可点击。带凭据或令牌的链接也会原样显示，分享截图前请检查。底栏和消息中心统一「图片链接加载失败。」PDF 保留图题，不印失败原因或链接。

## 单独测试

- 超时：`![超时](https://httpbingo.org/delay/10s)`。这是延迟服务，网络代理改变响应时会影响结果。
- 单张超过 10 MiB：`![超限](https://upload.wikimedia.org/wikipedia/commons/3/3f/Fronalpstock_big.jpg)`。已核对响应长度为 14,679,474 字节。
- 合计上限：同一新草稿粘贴下方两行。两条 URL 各 9,120,052 字节，先加载的图应显示，累计超过 16 MiB 时另一处应显示「文档图片合计超过 16 MiB。」取图太慢可能先触发超时。实际图像来源：[Wikimedia Commons：Cerreto Guidi, panorama 01](https://commons.wikimedia.org/wiki/File:Cerreto_Guidi,_panorama_01.jpg)。

```markdown
![约 8.7 MiB（一）](https://upload.wikimedia.org/wikipedia/commons/a/a3/Cerreto_Guidi%2C_panorama_01.jpg)

![约 8.7 MiB（二）](https://upload.wikimedia.org/wikipedia/commons/a/a3/Cerreto_Guidi%2C_panorama_01.jpg?case=2)
```

两个链接刻意不同，测试两次资源计入文档额度；完全相同的 URL 会复用快照，不适合作为合计超限样例。稳定的合计容量回归使用 `node --test tests/external-images-checks.mjs`。公网上游样例可以用 `node tests/external-images-browser-checks.mjs --public-failures` 验证，不纳入默认离线回归。

### 本机路径缺图

```markdown
![相对路径](./missing.png)

![本机路径](file:///tmp/missing.png)
```

原图位置分别提示无法从相对路径、本机路径读取；图题不带错误后缀。消息中心只新增一条「图片未加载。」，不会计入「图片链接加载失败。」。点击底栏打开「请重新插入本地或网络图片。」并跳到第一处本机路径缺图；点击消息中心打开相同弹窗但不跳转。仅改正文或分页不增加次数，移除两处缺图后该警告显示已恢复。
