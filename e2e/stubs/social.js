// Stands in for @dash-sites/core/social in e2e/publish-dialog.mjs: a site with no comment settings or polls.
export const socialConfig = () => ({});
export class SocialReader {
  static connect = async () => ({
    getSettings: async () => ({ value: undefined }),
    listMembers: async () => ({ value: [] }),
    getPoll: async () => ({ value: undefined }),
  });
}
export class SocialWriter {
  static async on() {
    throw new Error('this key writes sites only');
  }
}
