// 짠딜 화면 설정. 여기 있는 값은 모두 공개돼도 되는 값이다. (비밀 키는 넣지 않는다)
window.ZZANDEAL_CONFIG = {
  // 미픽과 함께 쓰는 Supabase 프로젝트. 짠딜은 그 안의 zzandeal 스키마만 쓴다.
  supabaseUrl: "https://irsdzfgizegrgjqduhxk.supabase.co",
  // 브라우저용 공개 키(publishable key). 미픽 화면에 들어 있는 것과 같은 키다.
  supabaseKey: "sb_publishable_f0txHqok5b-fmv9JAiCrVw_9T0sHwnC",
  schema: "zzandeal",
  // 푸시 알림용 VAPID 공개 키. README의 '알림 설정'대로 만든 뒤 여기에 붙여 넣는다. 비어 있으면 알림 버튼이 꺼진다.
  vapidPublicKey: "",
};
