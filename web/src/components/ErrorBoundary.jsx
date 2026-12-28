import { Component } from 'react';

// 渲染异常兜底：阻止单个视图错误导致整个应用白屏；不输出堆栈中的用户数据。
export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
    this.handleHome = this.handleHome.bind(this);
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error) {
    // 仅记录错误名称/消息（不含 URL、播放地址等敏感信息）
    console.error('[hongguo-web] 页面渲染异常：', error && error.message ? error.message : 'unknown');
  }

  handleHome() {
    this.setState({ failed: false });
  }

  render() {
    if (this.state.failed) {
      return (
        <div className="page">
          <div className="state-panel state-error" role="alert">
            <h1>页面出现异常</h1>
            <p>界面渲染时发生错误，请刷新页面重试；本机收藏与进度不会因此被清除。</p>
            <a className="btn btn-primary" href="#/" onClick={this.handleHome}>
              返回首页
            </a>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
