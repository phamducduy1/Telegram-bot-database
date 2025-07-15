import { useState } from 'react'
import FileUpload from './components/FileUpload'
import FileRetrieve from './components/FileRetrieve'

function App() {
  return (
    <div style={{
      display: 'flex',
      flexDirection: 'row',
      alignItems: 'stretch',
      justifyContent: 'center',
      minHeight: '100vh',
      gap: '40px'
    }}>
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <FileUpload />
      </div>
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <FileRetrieve />
      </div>
    </div>
  )
}

export default App
