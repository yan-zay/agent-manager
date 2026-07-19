import { createApp } from 'vue'
import 'element-plus/dist/index.css'
import App from './App.vue'
import router from './router'
import './styles/main.css'

const app = createApp(App)

// 图标按需导入：各组件通过 @element-plus/icons-vue 局部导入所需图标

app.use(router)

app.mount('#app')
