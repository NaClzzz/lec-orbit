/** 通过 LecSSO 校验后的当前工作室成员身份。 */
export interface AuthUser {
  userId: string;
  username: string;
  displayName: string;
  avatar: string;
  organizations: string[];
  roles: string[];
  isStudio: boolean;
  isCaptain: boolean;
  /** 是否为受控测试账号（不计入花名册、公告未读人数、考勤周榜与考核分母）。 */
  isTestAccount?: boolean;
}
