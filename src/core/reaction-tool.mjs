export const REACTION_TOOL_NAME='qq_reaction';
export const reactionArgumentKeys=new Set(['action','mood','query','requested','file','confirmShared']);
export const reactionToolSpec={
  type:'function',name:REACTION_TOOL_NAME,
  description:'当前 QQ 账号的语境表情：先选共享本地图库，无合适内容再搜索缓存；也可只读检查状态或按用户明确要求收藏/开关。只返回真实本地图片路径，不直接发送 QQ 消息，不执行终端命令。',
  inputSchema:{type:'object',additionalProperties:false,properties:{
    action:{type:'string',enum:['pick','status','import','off','on']},
    mood:{type:'string',enum:['joy','amused','speechless','confused','thinking','encouragement','shock','tired']},
    query:{type:'string',maxLength:120},requested:{type:'boolean'},file:{type:'string'},confirmShared:{type:'boolean'}
  },required:['action']}
};
