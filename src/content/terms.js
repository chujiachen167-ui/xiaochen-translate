/* Local, exact UI phrases, resolved per control before queue/cache lookup.
   Do not rewrite words in prose, user content or model responses. */
(function(g){
  'use strict';
  const NS=g.__IMT__;
  if (!NS) return;
  const region='nav,aside,[role="navigation"],[role="menubar"],[role="tablist"],[role="menu"],[role="toolbar"],header,form,dialog';
  const controls='a,button,summary,th,label,legend,[role="link"],[role="button"],[role="menuitem"],[role="tab"],[role="treeitem"],[role="option"]';
  const brand=/^(?:GitHub(?: Copilot| Actions| Pages| Desktop| CLI| Codespaces)?|Copilot(?: Pro\+?| Business| Enterprise| Chat)?|Codespaces|Dependabot|GitLab|Bitbucket|WordPress|TypeScript|JavaScript|Visual Studio Code|VS Code|OpenAI|ChatGPT|Gemini|DeepL|Microsoft Edge|OneDrive|Slack|Notion|Figma|YouTube|Docker|Kubernetes|README|API|HTML|CSS|HTTP|JSON|SSH|GPG|OAuth|WebAuthn)$/;
  const make=source=>new Map(source.split('\n').filter(Boolean).map(line=>{
    const [k,cn,tw]=line.split('|');
    return [k,[cn,tw||cn]];
  }));
  const common=make(`general|常规|一般
settings|设置|設定
preferences|偏好设置|偏好設定
access|访问权限|存取權限
moderation|内容审核|內容審核
content moderation|内容审核|內容審核
overview|概览|總覽
dashboard|控制台|控制台
profile|个人资料|個人資料
account|账户|帳戶
members|成员|成員
notifications|通知
security|安全
permissions|权限|權限
privacy|隐私|隱私權
integrations|集成|整合
applications|应用|應用程式
actions|操作
activity|动态|動態
projects|项目|專案
insights|洞察
search|搜索|搜尋
products|产品|產品
developers|开发者|開發者
businesses|企业|企業
resources|资源|資源
pricing|定价|定價
sign in|登录|登入
sign up|注册|註冊
help|帮助|說明
documentation|文档|文件
community|社区|社群
tools|工具
learn|学习|學習
about|关于|關於
blog|博客|部落格
support|支持|支援
more|更多
language|语言|語言
languages|语言|語言
appearance|外观|外觀
theme|主题|佈景主題
history|历史记录|歷史紀錄
downloads|下载|下載
filters|筛选|篩選
filter|筛选|篩選
favorites|收藏|我的最愛
all|全部
today|今天
previous|上一页|上一頁
next|下一页|下一頁
open in new tab|在新标签页打开|在新分頁開啟
copilot settings|Copilot 设置|Copilot 設定
github copilot settings|GitHub Copilot 设置|GitHub Copilot 設定
copilot code review|Copilot 代码审查|Copilot 程式碼審查
manage copilot|管理 Copilot
enable copilot|启用 Copilot|啟用 Copilot
disable copilot|停用 Copilot
about copilot|关于 Copilot|關於 Copilot
github apps|GitHub 应用|GitHub 應用程式
oauth apps|OAuth 应用|OAuth 應用程式
api keys|API 密钥|API 金鑰
pull requests|拉取请求|提取要求
merge requests|合并请求|合併請求
repository name|仓库名称|存放庫名稱
default branch|默认分支|預設分支
deploy keys|部署密钥|部署金鑰
rulesets|规则集|規則集
webhooks|网络钩子|網路掛鉤
collaborators|协作者|協作者
secrets and variables|机密与变量|機密與變數
advanced security|高级安全|進階安全性
security and quality|安全与质量|安全性與品質
code and automation|代码与自动化|程式碼與自動化
code, planning, and automation|代码、规划与自动化|程式碼、規劃與自動化`);
  const repository=make(`actions|工作流|工作流程
issues|议题|議題
discussions|讨论|討論
code|代码|程式碼
branches|分支
tags|标签|標籤
commits|提交|提交
releases|发布|發行版本
contributors|贡献者|貢獻者
environments|环境|環境
wiki|维基|維基
wikis|维基|維基
planning|规划|規劃
workflows|工作流|工作流程
runners|运行器|執行器
packages|软件包|套件
deployments|部署
watch|关注|關注
star|加星|加星號
fork|派生|分支複製
insights|统计|統計`);
  const docs=make(`reference|参考|參考
properties|属性|屬性
try it|试一试|試一試
constituent properties|组成属性|構成屬性
syntax|语法|語法
formal definition|形式定义|形式定義
formal syntax|形式语法|形式語法
examples|示例|範例
specifications|规范|規範
browser compatibility|浏览器兼容性|瀏覽器相容性
see also|另请参阅|另請參閱
compatibility|兼容性|相容性
guides|指南
tutorials|教程|教學
in this article|本文目录|本文章節`);
  const repoSignal=/^(?:pull requests|merge requests|repository name|default branch|deploy keys|webhooks|commits|repositories|rulesets|branches|code(?:, planning,)? and automation|secrets and variables|push rules|version control|codespaces)$/;
  const docSignal=/^(?:formal syntax|browser compatibility|constituent properties|formal definition|specifications|syntax|reference|css|html|javascript|tutorials|documentation)$/;
  const key=s=>s.trim().replace(/\s+/g,' ').toLowerCase();
  function visibleKey(node) {
    const walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT);
    const parts=[];
    while(walker.nextNode()) {
      const text=walker.currentNode;
      if (!text.data.trim() || /^(?:[\s\d(),.]+[kKmM]?\)?)$/.test(text.data.trim())) continue;
      const el=text.parentElement;
      if (el.closest('svg,code,kbd,[aria-hidden="true"],[hidden],[inert],.imt-trans,[data-imt-skip]')) continue;
      if (!NS.compact.hasInk(text)) continue;
      parts.push(text.data);
      if (parts.length>5) return '';
    }
    return key(parts.join(' ')).replace(/\s*\(?[\d.,]+[km]?\)?$/,'');
  }
  function context(root,scopes) {
    if (!root) return '';
    if (scopes.has(root)) return scopes.get(root);
    // Classify a menu from nearby labels, never the hostname or page body.
    const signals=new Set(), technical=new Set();
    const neighbors=root.querySelectorAll(controls+',h1,h2,h3,h4,[role=heading]');
    for (let i=0;i<neighbors.length && i<160;i++) {
      const n=neighbors[i];
      if (n.closest(region)!==root || n.closest('[hidden],[aria-hidden="true"],[inert],[data-imt-skip],.imt-trans')) continue;
      if (!n.getClientRects().length || n.childElementCount>12) continue;
      const text=visibleKey(n);
      if (repoSignal.test(text)) signals.add(text);
      if (docSignal.test(text)) technical.add(text);
    }
    const type=signals.size>=2 || signals.has('pull requests') || signals.has('merge requests') ? 'repo' :
      technical.size>=2 ? 'docs' : '';
    scopes.set(root,type);
    return type;
  }
  function resolve(unit,settings,scopes) {
    if (!unit.compact || settings.uiTerms===false || unit.text.length>72) return null;
    const el=unit.anchor;
    const root=el.closest(region);
    if (!root && !el.closest(controls)) return null;
    if (!root && el.closest('article p,blockquote,figcaption')) return null;
    if (el.closest('pre,code,kbd,[contenteditable="true"],[translate="no"]')) return null;
    const source=unit.text;
    if (brand.test(source)) return {label:source,keep:true};
    // Preserve a slug only when its spelling also occurs as an exact URL
    // segment of its own navigation link. Never send the address.
    const link=el.closest('a[href]');
    if (root && link && /^[a-z0-9]+(?:[._-][a-z0-9]+)+$/i.test(source) &&
        link.pathname?.split('/').includes(source)) return {label:source,keep:true};
    if (!['zh-CN','zh-TW'].includes(settings.targetLang)) return null;
    const k=key(source);
    const contextual=repository.has(k) || docs.has(k);
    if (contextual && root) unit.termRoot=root;
    const type=contextual ? context(root,scopes) : '';
    const pair=(type==='repo' && repository.get(k)) || (type==='docs' && docs.get(k)) || common.get(k);
    if (!pair) return null;
    return {label:pair[settings.targetLang==='zh-TW'?1:0],keep:false};
  }
  NS.uiTerms={resolve,region};
})(window);
