import {notFound} from "next/navigation";
import {PrivateSignInForm} from "@/components/private-session-controls";
import {PageHeading} from "@/components/ui/patterns";
import {workspaceCodeRecipients} from "@/lib/private-sign-in";
import {isPrivateWorkspaceBuild} from "@/lib/workspace-path";

export const dynamic = "force-dynamic";

export default function PrivateSignInPage() {
  if (!isPrivateWorkspaceBuild()) notFound();
  const signup = process.env.JOBLENS_OPEN_REGISTRATION === "1";
  return <section className="jl-panel jl-private-sign-in">
    <PageHeading kicker="JobLens · 求职助手" title="找到值得投的岗位，做好针对性的准备"
      description="上传简历，粘贴岗位描述或导入 BOSS 直聘插件报告，看看你有哪些优势、简历怎么改、面试怎么准备。" />
    <h2>{signup ? "登录 / 注册" : "登录"}</h2>
    <p>{signup ? "可以使用邮箱验证码登录或注册，也可以设置密码注册。" : "仅限已开通的账号。"}</p>
    <PrivateSignInForm signup={signup} codeEnabled={signup || workspaceCodeRecipients(process.env.JOBLENS_CLOUD_CODE_EMAILS).size > 0} />
    <p className="muted-copy">智能分析使用你自己的模型密钥，确认调用后由你的模型账户计费。</p>
  </section>;
}
