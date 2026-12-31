/* ==========================================================================
   write.config.js — 博客全局配置（写作台仓库 + 可选评论系统）
   --------------------------------------------------------------------------
   只有这个文件需要你手改。改完提交，刷新页面即可。

   当前配置对应：https://evereternity123.github.io
   写作台地址：  https://evereternity123.github.io/write.html
   ========================================================================== */
window.BLOG_CONFIG = {
  // 你的 GitHub 用户名
  owner: 'EverEternity123',

  // 存放公开博客静态站的仓库名
  repo: 'EverEternity123.github.io',

  // 存放全量源数据（含私密/隐藏文章 data/posts.json）的私有仓库名
  vaultRepo: 'blog-vault',

  // 私密源数据仓分支名
  vaultBranch: 'main',

  // 公开站分支名。GitHub 新建仓库默认是 main，老仓库可能是 master
  branch: 'main',

  // 写作台使用的全量文章源文件路径（仅存私密仓 vaultRepo，公开仓绝不存放、前台绝不拉取）
  path: 'data/posts.json',

  // 站点信息（首页介绍、关于页、页脚）的路径。
  // 写作台里「站点信息」那一屏改的就是它，同样是一次 commit。
  sitePath: 'data/site.json',

  // 自定义文章顺序的路径。写作台里「排序」那一屏改的就是它。
  orderPath: 'data/order.json',

  // 站点地址，仅用于界面上显示提示，可留空
  siteUrl: 'https://evereternity123.github.io',

  // 新文章默认作者。写作台里「作者」一栏留空时用它
  defaultAuthor: 'Ever Eternity',

  // ========================================================================
  // 可选评论系统配置（默认关闭）
  // ------------------------------------------------------------------------
  // · enabled: false（默认）时，文章页底部不加载任何第三方脚本，
  //   仅展示克制的「写信或交流」编辑联系卡片（自动关联 GitHub 与邮箱）。
  // · 如需开启第三方评论：
  //   1. 将 enabled 改为 true，选择 provider: 'giscus' 或 'waline' 并填好参数；
  //   2. ⚠️ CSP 安全策略说明：本站 HTML 默认采用严格 Content-Security-Policy
  //      （default-src 'self'）。开启外部评论后，需要在 post.html 的 CSP 中
  //      按需放行对应域名（并重新生成 p/*.html）：
  //      · Giscus：script-src 放行 https://giscus.app；frame-src 放行 https://giscus.app
  //      · Waline：script-src / style-src / connect-src 放行你的 Waline 域名
  // ========================================================================
  comments: {
    enabled: false,
    provider: 'giscus', // 'giscus' | 'waline'

    // 联系卡片显示的邮箱；留空时会自动从 data/site.json 的关于页正文中提取
    contactEmail: '',

    // Giscus 配置（基于 GitHub Discussions，前往 https://giscus.app/zh-CN 获取）
    giscus: {
      repo: 'EverEternity123/EverEternity123.github.io',
      repoId: '',
      category: 'Announcements',
      categoryId: '',
      mapping: 'pathname',
      strict: '0',
      reactionsEnabled: '1',
      emitMetadata: '0',
      inputPosition: 'top',
      lang: 'zh-CN',
      lightTheme: 'light',
      darkTheme: 'dark_dimmed'
    },

    // Waline 配置（自建评论服务端）
    waline: {
      serverURL: '',
      scriptUrl: '', // 填写你的 Waline 前端 JS 地址（或自托管路径）
      styleUrl: '',  // 填写你的 Waline 样式 CSS 地址（或自托管路径）
      lang: 'zh-CN',
      dark: 'html[data-theme="dark"]'
    }
  }
};
