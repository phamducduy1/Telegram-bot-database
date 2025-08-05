import FileUpload from './components/FileUpload'
import FileRetrieve from './components/FileRetrieve'
function App() {
  return (
    <div className="min-h-screen bg-gray-900 text-white flex">
      <div className="flex-1 flex items-center justify-center">
        <FileUpload />
      </div>
      <div className="flex-1 flex items-center justify-center">
        <FileRetrieve />
      </div>
    </div>
  )
}


export default App
